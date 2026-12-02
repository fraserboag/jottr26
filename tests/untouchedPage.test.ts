import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { after, describe, it } from 'node:test'
import { installBrowserGlobals } from './harness'

installBrowserGlobals()

const { openDatabase, closeDatabase } = await import('@/lib/db/dexie')
const {
  createPage,
  discardUntouchedPages,
  movePage,
  movePageToWorkspace,
  toggleFavorite,
  trashPage,
} = await import('@/lib/db/pages')
const { createWorkspace } = await import('@/lib/db/workspaces')
const { DOC_FIELD, isBlankDocument, openDoc, releaseAll, whenPersisted } = await import('@/lib/db/ydoc')

describe('auto-deleting untouched new notes', () => {
  let dbCounter = 0

  async function freshDb() {
    releaseAll()
    closeDatabase()
    dbCounter += 1
    return openDatabase(`untouched-test-${dbCounter}`)
  }

  after(() => {
    releaseAll()
    closeDatabase()
  })

  it('straight-deletes a newly created blank page (no trash) when navigating away', async () => {
    const db = await freshDb()
    const existing = await createPage({ title: 'Existing' })
    const blank = await createPage()
    await whenPersisted()

    // Staying on the blank page keeps it.
    assert.deepEqual(await discardUntouchedPages(blank), [])
    assert.ok(await db.pages.get(blank))

    // Navigating away to another page permanently deletes it without trashing.
    assert.deepEqual(await discardUntouchedPages(existing), [blank])
    assert.equal(await db.pages.get(blank), undefined)
    assert.equal(await db.docStates.get(blank), undefined)
    assert.equal(await db.docUpdates.where('pageId').equals(blank).count(), 0)
    assert.ok(await db.purges.get(blank))
    assert.ok(await db.pages.get(existing))
  })

  it('straight-deletes when navigating away to a non-page view (null)', async () => {
    const db = await freshDb()
    const blank = await createPage()
    await whenPersisted()

    assert.deepEqual(await discardUntouchedPages(null), [blank])
    assert.equal(await db.pages.get(blank), undefined)
    assert.ok(await db.purges.get(blank))
  })

  it('still deletes if background sync stamped updatedAt and serverUpdatedAt', async () => {
    const db = await freshDb()
    const blank = await createPage()
    await whenPersisted()

    await db.pages.update(blank, { updatedAt: Date.now() + 5000, serverUpdatedAt: Date.now() + 5000, dirty: 0, dirtyFields: [] })

    assert.deepEqual(await discardUntouchedPages(null), [blank])
    assert.equal(await db.pages.get(blank), undefined)
    assert.ok(await db.purges.get(blank))
  })

  it('keeps the page if text was typed into the title even before refreshDerived', async () => {
    const db = await freshDb()
    const id = await createPage()
    const handle = await openDoc(id)
    const title = handle.doc.getXmlFragment(DOC_FIELD).get(0) as Y.XmlElement
    handle.doc.transact(() => {
      title.insert(0, [new Y.XmlText('Draft')])
    })

    assert.equal(isBlankDocument(handle.doc), false)
    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(id))
    assert.equal(await db.purges.get(id), undefined)
  })

  it('keeps the page if text was typed into the body', async () => {
    const db = await freshDb()
    const id = await createPage()
    const handle = await openDoc(id)
    const body = handle.doc.getXmlFragment(DOC_FIELD).get(1) as Y.XmlElement
    handle.doc.transact(() => {
      body.insert(0, [new Y.XmlText('Hello')])
    })

    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(id))
  })

  it('keeps the page if a non-text block such as a divider was inserted', async () => {
    const db = await freshDb()
    const id = await createPage()
    const handle = await openDoc(id)
    const fragment = handle.doc.getXmlFragment(DOC_FIELD)
    handle.doc.transact(() => {
      fragment.insert(1, [new Y.XmlElement('horizontalRule')])
    })

    assert.equal(isBlankDocument(handle.doc), false)
    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(id))
  })

  it('keeps a page created with an initial title', async () => {
    const db = await freshDb()
    const id = await createPage({ title: 'Linked subpage' })

    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(id))
  })

  it('keeps a blank page that was favourited', async () => {
    const db = await freshDb()
    const id = await createPage()
    await toggleFavorite(id)

    assert.deepEqual(await discardUntouchedPages(null), [])
    assert.ok(await db.pages.get(id))
  })

  it('keeps a blank page that had a subpage added under it', async () => {
    const db = await freshDb()
    const parent = await createPage()
    const child = await createPage({ parentId: parent })

    // Navigating from parent to child keeps parent because it now has a child.
    assert.deepEqual(await discardUntouchedPages(child), [])
    assert.ok(await db.pages.get(parent))
    assert.ok(await db.pages.get(child))

    // Navigating away from the untouched child deletes only the child.
    assert.deepEqual(await discardUntouchedPages(parent), [child])
    assert.ok(await db.pages.get(parent))
    assert.equal(await db.pages.get(child), undefined)
  })

  it('keeps a blank page that was moved or reordered', async () => {
    const db = await freshDb()
    const first = await createPage({ title: 'First' })
    const second = await createPage({ title: 'Second' })
    const blank = await createPage()

    await movePage(blank, first, 0)
    assert.deepEqual(await discardUntouchedPages(second), [])
    assert.ok(await db.pages.get(blank))

    const space = await createWorkspace('Work')
    const another = await createPage()
    await movePageToWorkspace(another, space)
    assert.deepEqual(await discardUntouchedPages(second), [])
    assert.ok(await db.pages.get(another))
  })

  it('does not purge a blank page the user explicitly moved to trash', async () => {
    const db = await freshDb()
    const id = await createPage()
    await trashPage(id)

    assert.deepEqual(await discardUntouchedPages(null), [])
    const row = await db.pages.get(id)
    assert.ok(row)
    assert.ok(row.deletedAt > 0)
    assert.equal(await db.purges.get(id), undefined)
  })

  it('does not auto-delete a page after it was edited, left, and later emptied', async () => {
    const db = await freshDb()
    const other = await createPage({ title: 'Other' })
    const id = await createPage()
    const handle = await openDoc(id)
    const body = handle.doc.getXmlFragment(DOC_FIELD).get(1) as Y.XmlElement
    handle.doc.transact(() => {
      body.insert(0, [new Y.XmlText('Temporary')])
    })

    // First navigation away keeps it and stops tracking it as a brand-new draft.
    assert.deepEqual(await discardUntouchedPages(other), [])
    assert.ok(await db.pages.get(id))

    // Emptying it later and navigating away again leaves it intact.
    handle.doc.transact(() => {
      body.delete(0, body.length)
    })
    assert.equal(isBlankDocument(handle.doc), true)
    assert.deepEqual(await discardUntouchedPages(other), [])
    assert.ok(await db.pages.get(id))
  })

  it('deletes the first untouched new page when creating and opening a second one', async () => {
    const db = await freshDb()
    const first = await createPage()
    const second = await createPage()

    assert.deepEqual(await discardUntouchedPages(second), [first])
    assert.equal(await db.pages.get(first), undefined)
    assert.ok(await db.pages.get(second))
  })
})
