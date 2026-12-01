import { getSchema } from '@tiptap/core'
import type { Node as PMNode, Schema } from '@tiptap/pm/model'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { pageExtensions } from '@/components/editor/extensions/page'
import { ancestors } from '@/components/workspace/pageTrail'
import { convertChecklists } from '@/lib/db/checklists'
import { activeDatabase } from '@/lib/db/dexie'
import { bySortKey } from '@/lib/db/pages'
import type { PageRow } from '@/lib/db/schema'
import { repairSubpageTitles } from '@/lib/db/subpages'
import { DOC_FIELD, loadedDoc, openDoc, readTitle, refreshFromDisk } from '@/lib/db/ydoc'
import type { SubpageGroup } from './docDef'
import { planExport } from './plan'

export interface LoadedExportPage {
  page: PageRow
  zipPath: string
  doc: PMNode
  breadcrumb: string[]
  subpages: SubpageGroup[]
}

export interface LoadedExport {
  archiveName: string
  pages: LoadedExportPage[]
}

let cachedSchema: Schema | null = null

function getPageSchema(): Schema {
  if (!cachedSchema) cachedSchema = getSchema(pageExtensions())
  return cachedSchema
}

/** Converts a live Y.Doc into a schema-validated ProseMirror document without
 *  mutating the live document (legacy checklists and subpage headings are
 *  normalised on a temporary in-memory clone). */
export function yDocToProseMirror(source: Y.Doc, schema: Schema = getPageSchema()): PMNode {
  const scratch = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(source))
    convertChecklists(scratch)
    repairSubpageTitles(scratch)
    const fragment = scratch.getXmlFragment(DOC_FIELD)
    if (fragment.length === 0) {
      return schema.node('doc', null, [schema.node('title'), schema.node('paragraph')])
    }
    return yXmlFragmentToProseMirrorRootNode(fragment, schema)
  } finally {
    scratch.destroy()
  }
}

/** Loads a page and all of its live subpages from Dexie ready for PDF export. */
export async function loadExportPages(rootId: string): Promise<LoadedExport> {
  const db = activeDatabase()
  if (!db) throw new Error('Sign in to export notes.')

  const [storedPages, allWorkspaces] = await Promise.all([
    db.pages.where('deletedAt').equals(0).toArray(),
    db.workspaces.toArray(),
  ])

  // Prefer live in-memory titles for any open Y.Docs so a title typed just
  // before clicking Export isn't held back by the editor's 400ms debounce.
  const allPages = storedPages.map((page) => {
    const open = loadedDoc(page.id)
    if (!open || open.doc.getXmlFragment(DOC_FIELD).length === 0) return page
    const liveTitle = readTitle(open.doc)
    return liveTitle === page.title ? page : { ...page, title: liveTitle }
  })

  const plan = planExport(rootId, allPages)

  // Verify every remote page in the export tree has reached this device.
  const remoteEntries = plan.entries.filter((entry) => entry.page.origin === 'remote')
  if (remoteEntries.length > 0) {
    const states = await db.docStates.bulkGet(remoteEntries.map((entry) => entry.page.id))
    const missing = remoteEntries.filter((_entry, index) => (states[index]?.version ?? 0) === 0)
    if (missing.length === 1) {
      throw new Error(`“${missing[0].page.title || 'Untitled'}” hasn’t finished syncing to this device yet.`)
    }
    if (missing.length > 1) {
      throw new Error(`${missing.length} subpages haven’t finished syncing to this device yet.`)
    }
  }

  const byId = new Map(allPages.map((page) => [page.id, page]))
  const workspaceById = new Map(allWorkspaces.map((ws) => [ws.id, ws]))

  const sorted = [...allPages].sort(bySortKey)
  const childrenOf = new Map<string, PageRow[]>()
  for (const page of sorted) {
    if (!page.parentId) continue
    let list = childrenOf.get(page.parentId)
    if (!list) {
      list = []
      childrenOf.set(page.parentId, list)
    }
    list.push(page)
  }

  const schema = getPageSchema()
  const loaded: LoadedExportPage[] = []

  for (const entry of plan.entries) {
    const handle = await openDoc(entry.page.id)
    await refreshFromDisk(handle).catch(() => undefined)
    const doc = yDocToProseMirror(handle.doc, schema)

    const workspace = workspaceById.get(entry.page.workspaceId)
    const trail = ancestors(byId, entry.page)
      .reverse()
      .map((ancestor) => ancestor.title || 'Untitled')
    const breadcrumb = workspace?.name ? [workspace.name, ...trail] : trail

    const directChildren = (childrenOf.get(entry.page.id) ?? []).filter(
      (child) => child.workspaceId === entry.page.workspaceId,
    )
    const subpages: SubpageGroup[] = directChildren.map((child) => ({
      title: child.title || 'Untitled',
      children: (childrenOf.get(child.id) ?? [])
        .filter((grand) => grand.workspaceId === entry.page.workspaceId)
        .map((grand) => grand.title || 'Untitled'),
    }))

    loaded.push({
      page: entry.page,
      zipPath: entry.zipPath,
      doc,
      breadcrumb,
      subpages,
    })
  }

  return {
    archiveName: plan.archiveName,
    pages: loaded,
  }
}
