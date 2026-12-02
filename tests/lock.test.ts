import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import { FakeServer, installBrowserGlobals } from './harness'
import { page, pageSchema, paragraph } from './editor'

installBrowserGlobals()

const { openDatabase, closeDatabase } = await import('@/lib/db/dexie')
const {
  createPage,
  discardUntouchedPages,
  movePage,
  setPageLocked,
  toggleFavorite,
  trashPage,
} = await import('@/lib/db/pages')
const { releaseAll, whenPersisted } = await import('@/lib/db/ydoc')
const { SyncEngine } = await import('@/lib/sync/engine')
const { generateUnlockPhrase, matchesUnlockPhrase } = await import('@/lib/util/unlockPhrase')
const { LockGuard } = await import('@/components/editor/extensions/lockGuard')

describe('unlockPhrase', () => {
  it('generates three distinct lowercase words', () => {
    for (let i = 0; i < 20; i += 1) {
      const phrase = generateUnlockPhrase()
      const words = phrase.split(' ')
      assert.equal(words.length, 3)
      assert.equal(new Set(words).size, 3)
      for (const word of words) {
        assert.match(word, /^[a-z]+$/)
      }
    }
  })

  it('matches case-insensitively with normalized whitespace and rejects mismatches', () => {
    const phrase = 'amber copper lantern'
    assert.equal(matchesUnlockPhrase('amber copper lantern', phrase), true)
    assert.equal(matchesUnlockPhrase('  Amber   COPPER  Lantern  ', phrase), true)
    assert.equal(matchesUnlockPhrase('amber copper', phrase), false)
    assert.equal(matchesUnlockPhrase('amber copper lanter', phrase), false)
    assert.equal(matchesUnlockPhrase('', phrase), false)
  })
})

describe('locked notes in local db', () => {
  let dbCounter = 0

  async function freshDb() {
    releaseAll()
    closeDatabase()
    dbCounter += 1
    return openDatabase(`lock-test-${dbCounter}`)
  }

  after(() => {
    releaseAll()
    closeDatabase()
  })

  it('blocks trashing and adding subpages while locked, but allows favourites and reordering', async () => {
    const db = await freshDb()
    const first = await createPage({ title: 'First' })
    const second = await createPage({ title: 'Second' })
    await whenPersisted()

    await setPageLocked(first, true)
    assert.equal((await db.pages.get(first))?.isLocked, 1)

    // Cannot trash while locked.
    await trashPage(first)
    assert.equal((await db.pages.get(first))?.deletedAt, 0)

    // Cannot add a subpage under a locked note.
    await assert.rejects(() => createPage({ parentId: first, title: 'Child' }), /Unlock this note/)

    // Favourites remain allowed.
    await toggleFavorite(first)
    assert.equal((await db.pages.get(first))?.isFavorite, 1)

    // Sidebar reordering remains allowed.
    const beforeKey = (await db.pages.get(first))!.sortKey
    await movePage(first, '', 2)
    const afterKey = (await db.pages.get(first))!.sortKey
    assert.notEqual(afterKey, beforeKey)

    // Unlocking re-enables adding subpages and trashing.
    await setPageLocked(first, false)
    assert.equal((await db.pages.get(first))?.isLocked, 0)

    const child = await createPage({ parentId: first, title: 'Child' })
    assert.equal((await db.pages.get(child))?.parentId, first)

    await trashPage(first)
    assert.ok((await db.pages.get(first))!.deletedAt > 0)
    assert.equal((await db.pages.get(second))?.deletedAt, 0)
  })

  it('keeps a locked blank page instead of discarding it as untouched', async () => {
    const db = await freshDb()
    const blank = await createPage()
    await whenPersisted()

    await setPageLocked(blank, true)
    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(blank))
  })
})

describe('locked note sync', () => {
  after(() => {
    releaseAll()
    closeDatabase()
  })

  it('syncs isLocked across devices without clobbering concurrent metadata edits', async () => {
    const server = new FakeServer()
    const makeDevice = (name: string) => {
      openDatabase(name)
      const engine = new SyncEngine(server.client(), name)
      const focus = () => {
        releaseAll()
        const db = openDatabase(name)
        const internals = engine as unknown as { db: unknown; isLeader: boolean; running: boolean }
        internals.db = db
        internals.isLeader = true
        internals.running = true
        return db
      }
      return {
        focus,
        async sync() {
          focus()
          await engine.syncOnce()
        },
        async page(id: string) {
          return focus().pages.get(id)
        },
      }
    }

    const laptop = makeDevice('lock-sync-laptop')
    const phone = makeDevice('lock-sync-phone')

    await laptop.sync()
    const pageId = await createPage({ title: 'Vault' })
    await whenPersisted()
    await laptop.sync()

    // Phone pulls the unlocked page.
    await phone.sync()
    assert.equal((await phone.page(pageId))?.isLocked, 0)

    // Laptop locks the note and pushes; phone stars it offline before syncing.
    laptop.focus()
    await setPageLocked(pageId, true)
    await laptop.sync()
    assert.equal(server.pages.get(pageId)?.is_locked, true)

    phone.focus()
    await toggleFavorite(pageId)
    await phone.sync()

    const phoneRow = await phone.page(pageId)
    assert.equal(phoneRow?.isLocked, 1, 'phone should adopt lock state from server')
    assert.equal(phoneRow?.isFavorite, 1, 'phone should keep its favourite toggle')
    assert.equal(server.pages.get(pageId)?.is_locked, true, 'phone star push must not unlock the note')
    assert.equal(server.pages.get(pageId)?.is_favorite, true)
  })
})

describe('LockGuard ProseMirror plugin', () => {
  function createGuardedState(initialEditable: boolean) {
    let editable = initialEditable
    const fakeEditor = {
      get isEditable() {
        return editable
      },
    }
    const addPlugins = LockGuard.config.addProseMirrorPlugins!
    const plugins = addPlugins.call({
      name: LockGuard.name,
      options: {},
      storage: {},
      editor: fakeEditor as never,
      type: null,
      parent: undefined,
    })
    const base = page(paragraph('Original'))
    const state = EditorState.create({
      doc: base.doc,
      schema: pageSchema,
      selection: base.selection,
      plugins,
    })
    return {
      state,
      setEditable(next: boolean) {
        editable = next
      },
    }
  }

  it('rejects local document mutations while locked, but allows selection and remote Yjs updates', () => {
    const harness = createGuardedState(false)
    let state = harness.state

    // Local text insert is blocked.
    const blockedInsert = state.apply(state.tr.insertText(' hacked'))
    assert.equal(blockedInsert.doc.textContent, state.doc.textContent)

    // Selection-only transaction is allowed.
    const moved = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)))
    assert.equal(moved.selection.from, 1)
    state = moved

    // Remote collaboration update (tagged with ySyncPluginKey) is allowed.
    const remoteTr = state.tr.insertText(' synced', state.doc.content.size - 1).setMeta(ySyncPluginKey, { isChangeOrigin: true })
    const afterRemote = state.apply(remoteTr)
    assert.ok(afterRemote.doc.textContent.includes('synced'))
    state = afterRemote

    // Unlocking restores local editing.
    harness.setEditable(true)
    const afterUnlock = state.apply(state.tr.insertText(' edited', state.doc.content.size - 1))
    assert.ok(afterUnlock.doc.textContent.includes('edited'))
  })
})
