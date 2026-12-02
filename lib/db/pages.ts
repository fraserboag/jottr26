import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing'
import * as Y from 'yjs'
import { activeDatabase, defaultWorkspaceId, type JottrDB } from './dexie'
import { restoreWorkspaceForPage } from './workspaces'
import { PAGE_FIELDS, type PageField, type PageRow } from './schema'
import { forgetEditedTimes, writeEditedAt } from './editedAt'
import { forgetSearchTexts, writeSearchText } from './searchText'
import { DOC_FIELD, forgetDocs, isBlankDocument, notifyLocalEdit, openDoc, readPlainText, readTitle, refreshFromDisk } from './ydoc'
import { newId } from '@/lib/util/id'

interface UntouchedSnapshot {
  workspaceId: string
  parentId: string
  sortKey: string
}

/** Blank pages newly created on this device that the user has not yet left.
 *  Scoped per database so signing out or switching accounts never mixes them. */
const untouchedPages = new WeakMap<JottrDB, Map<string, UntouchedSnapshot>>()

function untouchedMap(database: JottrDB) {
  let map = untouchedPages.get(database)
  if (!map) {
    map = new Map()
    untouchedPages.set(database, map)
  }
  return map
}

function db() {
  const database = activeDatabase()
  if (!database) throw new Error('No open space')
  return database
}

/** Every local write goes through here: it stamps the edit time and flags the
 *  row for the sync engine in one place, so no mutation can forget to. The
 *  engine passes the database it was started against. Several ids are written
 *  in one transaction, and announced as one edit. */
export async function touch(
  ids: string | string[],
  patch: Partial<Pick<PageRow, PageField>>,
  database: JottrDB = db(),
) {
  const fields = Object.keys(patch) as PageField[]
  await flagEdited(ids, patch, database)
  // A title follows typing and waits with it; anything else is a deliberate
  // act on the page that should reach the other devices at once.
  notifyLocalEdit(fields.every((field) => field === 'title') ? 'text' : 'structure')
}

/** touch() without telling the sync engine, for a caller making several
 *  edits in one transaction: the engine counts what is pending straight
 *  away, and a read begun inside the transaction would be pulled into it. */
async function flagEdited(ids: string | string[], patch: Partial<Pick<PageRow, PageField>>, database: JottrDB) {
  const fields = Object.keys(patch) as PageField[]
  await database
    .pages.where('id')
    .anyOf(typeof ids === 'string' ? [ids] : ids)
    .modify((page) => {
      Object.assign(page, patch)
      // Always later than the last edit, even within one millisecond: a push
      // tells an edit made while it was in flight by this stamp moving, and
      // restoring a page, say, touches it twice in a row.
      page.updatedAt = Math.max(Date.now(), page.updatedAt + 1)
      // A clean row starts a fresh list; a row already waiting to be pushed
      // adds to its own. One with no list is dirty in every field already.
      const already = page.dirty ? page.dirtyFields : []
      page.dirtyFields = already && [...new Set([...already, ...fields])]
      page.dirty = 1
    })
}

function siblingsOf(parentId: string, workspaceId?: string): Promise<PageRow[]> {
  return liveChildren(db(), parentId, workspaceId)
}

/** The pages directly under these parents that are not in the trash, in
 *  sidebar order. `''` is the root. */
export async function liveChildren(database: JottrDB, parentIds: string | string[], workspaceId?: string) {
  const ids = typeof parentIds === 'string' ? [parentIds] : parentIds
  // One equals() per parent rather than anyOf(): anyOf walks a cursor row by
  // row, where equals() is a single getAll.
  const lists = await Promise.all(
    ids.map((id) => workspaceId
      ? database.pages.where('[workspaceId+deletedAt+parentId]').equals([workspaceId, 0, id]).toArray()
      : database.pages.where('[deletedAt+parentId]').equals([0, id]).toArray()),
  )
  return lists.flat().sort(bySortKey)
}

export const bySortKey = (a: PageRow, b: PageRow) =>
  a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1

/** `id` is for callers that have to point at the page before it exists, like a
 *  link written into the open document before this write has finished. */
export async function createPage(options: { id?: string; parentId?: string; title?: string; workspaceId?: string } = {}) {
  const parentId = options.parentId ?? ''
  const parent = parentId ? await db().pages.get(parentId) : undefined
  if (parentId && (!parent || parent.deletedAt)) throw new Error('Parent page is no longer available.')
  if (parent?.isLocked) throw new Error('Unlock this note before adding a subpage.')
  const fallback = options.workspaceId || parent ? undefined : await db().workspaces.filter((row) => !row.deletedAt && !row.purgedAt).first()
  const defaultId = defaultWorkspaceId(db())
  const initial = await db().workspaces.get(defaultId)
  const workspaceId = parent?.workspaceId ?? options.workspaceId ?? (initial && !initial.deletedAt && !initial.purgedAt ? defaultId : fallback?.id ?? defaultId)
  if (parent && options.workspaceId && options.workspaceId !== parent.workspaceId) throw new Error('Pages must stay in their parent space.')
  const workspace = await db().workspaces.get(workspaceId)
  if (!workspace || workspace.deletedAt || workspace.purgedAt) throw new Error('Space is no longer available.')
  const siblings = await siblingsOf(parentId, workspaceId)
  const last = siblings.at(-1)
  const now = Date.now()
  const id = options.id ?? newId()

  const page: PageRow = {
    id,
    workspaceId,
    workspaceDeletionId: '',
    title: options.title ?? '',
    parentId,
    sortKey: generateKeyBetween(last?.sortKey ?? null, null),
    isFavorite: 0,
    isLocked: 0,
    deletedAt: 0,
    createdAt: now,
    updatedAt: now,
    serverUpdatedAt: 0,
    dirty: 1,
    dirtyFields: [...PAGE_FIELDS],
    // This device owns the document's initial shape. A page that arrived from
    // the server is marked 'remote' and waits for its content instead.
    origin: 'local',
  }

  const database = db()
  await database.transaction('rw', [database.pages, database.docStates, database.workspaces], async () => {
    const current = await database.workspaces.get(workspaceId)
    if (!current || current.deletedAt || current.purgedAt) throw new Error('Space is no longer available.')
    await database.pages.add(page)
    await database.docStates.put({
      pageId: id, snapshot: new Uint8Array(), version: 0, dirty: 1, edits: 0,
    })
  })

  const handle = await openDoc(id, { seed: true })
  if (options.title) {
    const titleNode = handle.doc.getXmlFragment(DOC_FIELD).get(0)
    if (titleNode instanceof Y.XmlElement) {
      handle.doc.transact(() => {
        titleNode.insert(0, [new Y.XmlText(options.title!)])
      })
    }
  } else {
    untouchedMap(database).set(id, {
      workspaceId: page.workspaceId,
      parentId: page.parentId,
      sortKey: page.sortKey,
    })
  }

  notifyLocalEdit('structure')
  return id
}

async function isStillUntouched(database: JottrDB, pageId: string, initial: UntouchedSnapshot): Promise<boolean> {
  const page = await database.pages.get(pageId)
  if (!page) return false
  if (
    page.deletedAt > 0 ||
    page.title !== '' ||
    page.isFavorite ||
    page.isLocked ||
    page.workspaceId !== initial.workspaceId ||
    page.parentId !== initial.parentId ||
    page.sortKey !== initial.sortKey
  ) {
    return false
  }
  const child = await database.pages.where('parentId').equals(pageId).first()
  if (child) return false

  const handle = await openDoc(pageId)
  await refreshFromDisk(handle)
  return isBlankDocument(handle.doc)
}

/** Permanently deletes any newly created blank page the user has navigated away
 *  from without doing anything to it (straight delete, bypassing the trash).
 *  Leaves `keepPageId` (the page currently open) alone. */
export async function discardUntouchedPages(keepPageId: string | null): Promise<string[]> {
  const database = activeDatabase()
  if (!database) return []
  const tracked = untouchedPages.get(database)
  if (!tracked || tracked.size === 0) return []

  const candidates: Array<[string, UntouchedSnapshot]> = []
  for (const [id, initial] of tracked) {
    if (id === keepPageId) continue
    tracked.delete(id)
    candidates.push([id, initial])
  }
  if (candidates.length === 0) return []

  const toPurge: string[] = []
  for (const [id, initial] of candidates) {
    if (await isStillUntouched(database, id, initial)) {
      toPurge.push(id)
    }
  }
  if (toPurge.length === 0 || activeDatabase() !== database) return []
  await purge(toPurge)
  return toPurge
}

/** Mirrors the document back onto the row the sidebar reads, and into the
 *  text search reads. The title counts as a change worth syncing; the search
 *  text and edit time do not, and are kept off the row (see editedAt.ts). */
export async function refreshDerived(pageId: string) {
  // The editor flushes this as it closes, which can be just after its page
  // was purged or the account signed out of. The row is looked for first, so
  // that doesn't open a fresh, empty document for a page that is gone.
  if (!activeDatabase()) return
  const page = await db().pages.get(pageId)
  if (!page) return
  const handle = await openDoc(pageId)

  const title = readTitle(handle.doc)
  if (page.title !== title) await touch(pageId, { title })

  await writeSearchText(db(), pageId, readPlainText(handle.doc))
  if (handle.editedAt) await writeEditedAt(db(), pageId, handle.editedAt)
}

export async function toggleFavorite(pageId: string) {
  const page = await db().pages.get(pageId)
  if (!page) return
  await touch(pageId, { isFavorite: page.isFavorite ? 0 : 1 })
}

export async function setPageLocked(pageId: string, locked: boolean) {
  const page = await db().pages.get(pageId)
  if (!page) return
  const next: 0 | 1 = locked ? 1 : 0
  if ((page.isLocked ?? 0) === next) return
  await touch(pageId, { isLocked: next })
}

export async function movePage(pageId: string, parentId: string, index: number) {
  if (pageId === parentId) return
  if (await isDescendant(parentId, pageId)) return

  const page = await db().pages.get(pageId)
  const parent = parentId ? await db().pages.get(parentId) : undefined
  if (!page || page.deletedAt || (parentId && (!parent || parent.deletedAt || parent.workspaceId !== page.workspaceId))) return
  const siblings = (await siblingsOf(parentId, page.workspaceId)).filter((p) => p.id !== pageId)
  // A caller counting the page among its own siblings, as a drop inside the
  // parent it is already under does, asks for one place past the end.
  index = Math.min(index, siblings.length)
  const before = siblings[index - 1]?.sortKey ?? null
  const after = siblings[index]?.sortKey ?? null
  if (before === null || before !== after) {
    await touch(pageId, { parentId, sortKey: generateKeyBetween(before, after) })
    return
  }

  // Two devices can each pick the same key offline, and there is no key
  // between equal ones. Give the run that shares it fresh keys, with the page
  // at its place among them.
  let start = index - 1
  while (start > 0 && siblings[start - 1].sortKey === after) start -= 1
  let end = index
  while (end < siblings.length && siblings[end].sortKey === after) end += 1
  const run = [...siblings.slice(start, index).map((p) => p.id), pageId, ...siblings.slice(index, end).map((p) => p.id)]
  const keys = generateNKeysBetween(siblings[start - 1]?.sortKey ?? null, siblings[end]?.sortKey ?? null, run.length)
  // All at once, so a push never reads the run half renumbered.
  const database = db()
  await database.transaction('rw', database.pages, async () => {
    for (const [i, id] of run.entries()) {
      await flagEdited(id, id === pageId ? { parentId, sortKey: keys[i] } : { sortKey: keys[i] }, database)
    }
  })
  notifyLocalEdit('structure')
}

/** A workspace transfer is one local transaction and one queued server
 *  operation. The server moves the complete tree, including unseen children. */
export async function movePageToWorkspace(pageId: string, workspaceId: string, parentId = '', index?: number) {
  const database = db()
  const current = await database.pages.get(pageId)
  if (current?.workspaceId === workspaceId) {
    await movePage(pageId, parentId, index ?? (await siblingsOf(parentId, workspaceId)).length)
    return
  }
  await database.transaction('rw', [database.pages, database.workspaces, database.workspaceOperations], async () => {
    const page = await database.pages.get(pageId)
    const destination = await database.workspaces.get(workspaceId)
    const source = page && await database.workspaces.get(page.workspaceId)
    const parent = parentId ? await database.pages.get(parentId) : undefined
    if (!page || page.deletedAt || !source || source.deletedAt || source.purgedAt || !destination || destination.deletedAt || destination.purgedAt) throw new Error('Page or space is no longer available.')
    if (parentId && (!parent || parent.deletedAt || parent.workspaceId !== workspaceId)) throw new Error('Destination page is no longer available.')
    if (pageId === parentId || await isDescendant(parentId, pageId)) return
    if (workspaceId === page.workspaceId) return
    const siblings = await siblingsOf(parentId, workspaceId)
    const at = Math.max(0, Math.min(index ?? siblings.length, siblings.length))
    const before = siblings[at - 1]?.sortKey ?? null
    const after = siblings[at]?.sortKey ?? null
    let sortKey: string
    if (before !== null && before === after) {
      const keys = generateNKeysBetween(null, null, siblings.length + 1)
      for (const [position, sibling] of siblings.entries()) await flagEdited(sibling.id, { sortKey: keys[position < at ? position : position + 1] }, database)
      sortKey = keys[at]
    } else sortKey = generateKeyBetween(before, after)
    const ids = [pageId, ...await descendantsOf(pageId, () => true)]
    await flagEdited(ids, { workspaceId, workspaceDeletionId: '' }, database)
    await flagEdited(pageId, { parentId, sortKey }, database)
    await database.workspaceOperations.add({
      id: newId(), action: 'movePage', pageId, pageIds: ids, workspaceId,
      sourceWorkspaceId: page.workspaceId, sourceParentId: page.parentId, sourceSortKey: page.sortKey,
      expectedState: destination.stateToken, parentId, sortKey, queuedAt: Date.now(),
    })
  })
  notifyLocalEdit('structure')
}

async function isDescendant(candidate: string, ancestor: string): Promise<boolean> {
  // Visited rather than capped at a depth, so a deep tree cannot be looped
  // and a ring left by two offline moves still ends the walk.
  const seen = new Set<string>()
  for (let current = candidate; current && !seen.has(current); ) {
    if (current === ancestor) return true
    seen.add(current)
    const page = await db().pages.get(current)
    if (!page) return false
    current = page.parentId
  }
  return false
}

/** The pages under this one, reached only through children `follow` accepts.
 *  A merge of two offline moves can leave pages inside each other, so each
 *  page is visited once rather than looping forever. */
async function descendantsOf(pageId: string, follow: (page: PageRow) => boolean): Promise<string[]> {
  const root = await db().pages.get(pageId)
  const visited = new Set([pageId])
  const out: string[] = []
  const queue = [pageId]
  while (queue.length) {
    const id = queue.shift()!
    for (const child of await db().pages.where('parentId').equals(id).toArray()) {
      if (visited.has(child.id) || child.workspaceId !== root?.workspaceId || !follow(child)) continue
      visited.add(child.id)
      out.push(child.id)
      queue.push(child.id)
    }
  }
  return out
}

/** Soft delete. Live children follow their parent into the trash so the tree
 *  stays coherent, and everything is restorable. A child already in the trash
 *  keeps its own deletion, so restoring the parent leaves it there. */
export async function trashPage(pageId: string) {
  const page = await db().pages.get(pageId)
  if (!page || page.isLocked) return
  const live = await descendantsOf(pageId, (child) => child.deletedAt === 0)
  await touch([pageId, ...live], { deletedAt: Date.now() })
}

export async function restorePage(pageId: string) {
  const page = await db().pages.get(pageId)
  if (!page) return
  const workspace = await db().workspaces.get(page.workspaceId)
  if (!workspace || workspace.purgedAt) return
  if (workspace.deletedAt) await restoreWorkspaceForPage(workspace.id, pageId)

  // Restoring into a trashed parent would hide the page again; lift it to the
  // root instead, which is the only outcome the user can actually see.
  const parent = page.parentId ? await db().pages.get(page.parentId) : null
  const parentId = parent && !parent.deletedAt && parent.workspaceId === page.workspaceId ? page.parentId : ''

  // Workspace recovery restores one note at a time, including later restores
  // after the workspace has reactivated. Ordinary page deletions keep subtree recovery.
  const together = workspace.deletedAt || page.workspaceDeletionId ? [] : await descendantsOf(pageId, (child) => child.deletedAt === page.deletedAt && child.workspaceDeletionId === page.workspaceDeletionId)
  await touch([pageId, ...together], { deletedAt: 0, workspaceDeletionId: '' })
  // Its old key belongs to its old siblings, and may equal a root page's.
  if (parentId !== page.parentId) {
    const last = (await siblingsOf(parentId, page.workspaceId)).at(-1)
    await touch(pageId, { parentId, sortKey: generateKeyBetween(last?.sortKey ?? null, null) })
  }
}

/** Takes the trashed pages under this one with it. A live page under it, such
 *  as one another device added after the trashing, stays. */
export async function deleteForever(pageId: string) {
  await purge([pageId, ...(await descendantsOf(pageId, (page) => page.deletedAt > 0))])
}

/** Forgets the pages here and queues them for the server, in one transaction,
 *  so a purge made offline is held until it can be sent. */
async function purge(ids: string[]) {
  const database = db()
  const queuedAt = Date.now()
  await database.transaction(
    'rw',
    [database.pages, database.docStates, database.docUpdates, database.purges, database.meta],
    async () => {
      await forgetPages(database, ids)
      await database.purges.bulkPut(ids.map((id) => ({ id, queuedAt })))
    },
  )
  notifyLocalEdit('structure')
}

/** Drops every trace of these pages from this device, without queueing
 *  anything for the server. Used both here and when a pull learns that another
 *  device deleted them for good. */
export async function forgetPages(database: JottrDB, ids: string[]) {
  if (ids.length === 0) return
  const tracked = untouchedPages.get(database)
  if (tracked) for (const id of ids) tracked.delete(id)
  await database.transaction(
    'rw',
    [database.pages, database.docStates, database.docUpdates, database.meta],
    async () => {
      await database.pages.bulkDelete(ids)
      await database.docStates.bulkDelete(ids)
      await database.docUpdates.where('pageId').anyOf(ids).delete()
      await forgetSearchTexts(database, ids)
      await forgetEditedTimes(database, ids)
    },
  )
  forgetDocs(ids)
}

export async function emptyTrash(workspaceIds?: string[]) {
  // Only what is in the trash, as the confirm counted it. A live page under a
  // trashed one stays, as deleteForever leaves it.
  const active = new Set(workspaceIds ?? (await db().workspaces.filter((row) => !row.deletedAt && !row.purgedAt).primaryKeys()) as string[])
  const trashed = (await db().pages.where('deletedAt').above(0).filter((page) => active.has(page.workspaceId)).primaryKeys()) as string[]
  if (trashed.length === 0) return
  await purge(trashed)
}

export type DropZone = 'before' | 'after' | 'inside'

/** Reordering from the sidebar. Sort keys are fractional strings, so dropping a
 *  page between two others rewrites one row rather than renumbering a list. */
export async function dropRelative(dragId: string, targetId: string, zone: DropZone) {
  if (dragId === targetId) return
  const target = await db().pages.get(targetId)
  const dragged = await db().pages.get(dragId)
  if (!target || !dragged) return
  if (target.workspaceId !== dragged.workspaceId) {
    if (zone === 'inside') await movePageToWorkspace(dragId, target.workspaceId, targetId)
    else {
      const siblings = await siblingsOf(target.parentId, target.workspaceId)
      const index = siblings.findIndex((page) => page.id === targetId)
      if (index >= 0) await movePageToWorkspace(dragId, target.workspaceId, target.parentId, index + (zone === 'after' ? 1 : 0))
    }
    return
  }

  if (zone === 'inside') {
    const children = await siblingsOf(targetId)
    await movePage(dragId, targetId, children.length)
    return
  }

  const siblings = (await siblingsOf(target.parentId, target.workspaceId)).filter((page) => page.id !== dragId)
  const index = siblings.findIndex((page) => page.id === targetId)
  if (index < 0) return
  await movePage(dragId, target.parentId, zone === 'after' ? index + 1 : index)
}
