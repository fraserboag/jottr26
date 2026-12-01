import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import * as Y from 'yjs'
import { installBrowserGlobals } from './harness'
import { pageSchema, paragraph } from './editor'
import type { PageRow } from '@/lib/db/schema'
import { planExport, sanitizeFileName } from '@/lib/export/plan'
import { buildPdfDocument, formatExportDate } from '@/lib/export/docDef'
import { buildZip, crc32 } from '@/lib/export/zip'
import { renderPdf } from '@/lib/export/pdf'

installBrowserGlobals()

const { openDatabase, closeDatabase } = await import('@/lib/db/dexie')
const { createPage } = await import('@/lib/db/pages')
const { DOC_FIELD, openDoc, releaseAll, whenPersisted } = await import('@/lib/db/ydoc')
const { loadExportPages, yDocToProseMirror } = await import('@/lib/export/load')

const row = (id: string, title: string, parentId = '', sortKey = id, workspaceId = 'pages'): PageRow => ({
  id,
  workspaceId,
  workspaceDeletionId: '',
  title,
  parentId,
  sortKey,
  isFavorite: 0,
  deletedAt: 0,
  createdAt: 0,
  updatedAt: 0,
  serverUpdatedAt: 0,
  dirty: 0,
  origin: 'local',
})

const FIXED_DATE = new Date(Date.UTC(2026, 11, 1, 12, 0, 0))

describe('export planning', () => {
  it('sanitizes filenames for APFS, FAT32 and exFAT thumb drives', () => {
    assert.equal(sanitizeFileName('Q4: Budget / Forecast?*'), 'Q4- Budget - Forecast--')
    assert.equal(sanitizeFileName('  ...trailing...  '), 'trailing')
    assert.equal(sanitizeFileName('   '), 'Untitled')
    assert.equal(sanitizeFileName('a'.repeat(150)).length, 100)
  })

  it('places a leaf page at the root of its zip', () => {
    const plan = planExport('a', [row('a', 'Tax 2026')])
    assert.equal(plan.archiveName, 'Tax 2026.zip')
    assert.deepEqual(
      plan.entries.map((entry) => entry.zipPath),
      ['Tax 2026.pdf'],
    )
  })

  it('mirrors nested subpages in folders and deduplicates collisions case-insensitively', () => {
    const pages = [
      row('root', 'Project', '', 'a'),
      row('c1', 'Project', 'root', 'b'), // Same title as parent folder!
      row('c2', 'notes', 'root', 'c'),
      row('c3', 'Notes', 'root', 'd'), // Case-insensitive collision with sibling
      row('g1', 'Milestone 1', 'c2', 'e'),
      row('other', 'Other Space', 'root', 'f', 'work'), // Wrong space
    ]
    const plan = planExport('root', pages)
    assert.equal(plan.archiveName, 'Project.zip')
    assert.deepEqual(
      plan.entries.map((entry) => entry.zipPath),
      [
        'Project/Project.pdf',
        'Project/Project (2).pdf',
        'Project/notes/notes.pdf',
        'Project/notes/Milestone 1.pdf',
        'Project/Notes (2).pdf',
      ],
    )
  })

  it('handles parent cycles without looping forever', () => {
    const pages = [row('a', 'Alpha', 'b', 'a'), row('b', 'Beta', 'a', 'b')]
    const plan = planExport('a', pages)
    assert.deepEqual(
      plan.entries.map((entry) => entry.zipPath),
      ['Alpha/Alpha.pdf', 'Alpha/Beta.pdf'],
    )
  })
})

describe('PDF document definition', () => {
  it('includes breadcrumb and export date above the title', () => {
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Q4 Plan')),
      paragraph('Body text'),
    ])
    const def = buildPdfDocument({
      doc,
      breadcrumb: ['Personal', 'Finances'],
      subpages: [],
      exportedAt: FIXED_DATE,
    })

    const content = def.content as Array<{ text?: unknown }>
    assert.equal(content[0].text, `Personal / Finances  ·  Exported ${formatExportDate(FIXED_DATE)}`)
    assert.equal(content[1].text, 'Q4 Plan')
    assert.equal(def.info?.title, 'Q4 Plan')
  })

  it('renders inline marks, external links, and strips internal app links to plain text', () => {
    const { bold, italic, underline, strike, code, link } = pageSchema.marks
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Formatting')),
      pageSchema.node('paragraph', null, [
        pageSchema.text('Bold', [bold.create()]),
        pageSchema.text(' '),
        pageSchema.text('Styled', [italic.create(), underline.create(), strike.create()]),
        pageSchema.text(' '),
        pageSchema.text('x → y', [code.create()]),
        pageSchema.text(' '),
        pageSchema.text('Docs', [link.create({ href: 'https://example.com' })]),
        pageSchema.text(' '),
        pageSchema.text('Other note', [link.create({ href: '/app?p=abc123' })]),
      ]),
    ])

    const def = buildPdfDocument({
      doc,
      breadcrumb: ['Personal'],
      subpages: [],
      exportedAt: FIXED_DATE,
      baseUrl: 'https://jottr.app/app?p=root',
    })
    const bodyPara = (def.content as unknown as Array<{ text: Array<Record<string, unknown>> }>)[2]
    const runs = bodyPara.text

    assert.equal(runs[0].bold, true)
    assert.equal(runs[2].italics, true)
    assert.deepEqual(runs[2].decoration, ['underline', 'lineThrough'])
    // Non-WinAnsi arrow inside inline code falls back to Roboto rather than dropping
    assert.equal(runs[4].font, 'Courier')
    assert.equal(runs[5].text, '→')
    assert.equal(runs[5].font, 'Roboto')
    assert.equal(runs[6].font, 'Courier')
    // External link stays clickable; internal note link drops the dead href
    const extLink = runs.find((run) => run.text === 'Docs')
    const intLink = runs.find((run) => run.text === 'Other note')
    assert.equal(extLink?.link, 'https://example.com/')
    assert.equal(intLink?.link, undefined)
  })

  it('always expands folded accordions and renders callouts, code blocks, lists, and dividers', () => {
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Blocks')),
      pageSchema.node('accordion', { open: false }, [
        pageSchema.node('accordionTitle', { title: true }, pageSchema.text('Hidden Section')),
        pageSchema.node('accordionBody', null, [paragraph('Secret details')]),
      ]),
      pageSchema.node('callout', null, [paragraph('Important note')]),
      pageSchema.node('codeBlock', null, pageSchema.text('\tconst x = 1')),
      pageSchema.node('horizontalRule'),
      pageSchema.node('orderedList', { start: 3 }, [
        pageSchema.node('listItem', null, [paragraph('Third')]),
      ]),
    ])

    const def = buildPdfDocument({
      doc,
      breadcrumb: [],
      subpages: [],
      exportedAt: FIXED_DATE,
    })

    const json = JSON.stringify(def.content)
    assert.ok(json.includes('Hidden Section'))
    assert.ok(json.includes('Secret details'))
    const accordionBlock = (def.content as Array<{ stack?: Array<Record<string, unknown>> }>)[2]
    assert.equal(accordionBlock.stack?.[1]?.table, undefined)
    assert.ok(json.includes('Important note'))
    assert.ok(json.includes('  const x = 1'))
    assert.ok(json.includes('"start":3'))
  })

  it('computes finance table totals and right-aligns money cells', () => {
    const cell = (text: string, header = false) =>
      pageSchema.node(header ? 'tableHeader' : 'tableCell', null, [paragraph(text)])
    const table = pageSchema.node('table', { finance: true }, [
      pageSchema.node('tableRow', null, [cell('Item', true), cell('Cost', true)]),
      pageSchema.node('tableRow', null, [cell('Hosting'), cell('12.50')]),
      pageSchema.node('tableRow', null, [cell('Domain'), cell('7.50')]),
    ])
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Expenses')),
      table,
    ])

    const def = buildPdfDocument({
      doc,
      breadcrumb: ['Personal'],
      subpages: [],
      exportedAt: FIXED_DATE,
    })

    const tableBlock = (def.content as Array<{ table?: { headerRows?: number; body: Array<Array<Record<string, unknown>>> } }>)[2]
    assert.equal(tableBlock.table?.headerRows, 1)
    assert.equal(tableBlock.table?.body.length, 4) // header + 2 rows + totals row
    assert.equal(tableBlock.table?.body[1][1].alignment, 'right')
    assert.equal(tableBlock.table?.body[3][0].text, 'Total')
    assert.equal(tableBlock.table?.body[3][1].text, '20.00')
    assert.equal(tableBlock.table?.body[3][1].alignment, 'right')
  })

  it('renders subpages blocks for both depth 1 and depth 2', () => {
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Hub')),
      pageSchema.node('subpages', { depth: 2 }, [
        pageSchema.node('subpagesTitle', null, pageSchema.text('Topics')),
      ]),
    ])

    const def = buildPdfDocument({
      doc,
      breadcrumb: ['Personal'],
      subpages: [
        { title: 'Alpha', children: ['Sub A1', 'Sub A2'] },
        { title: 'Beta', children: [] },
      ],
      exportedAt: FIXED_DATE,
    })

    const json = JSON.stringify(def.content)
    assert.ok(json.includes('Topics'))
    assert.ok(json.includes('ALPHA'))
    assert.ok(json.includes('Sub A1'))
    assert.ok(json.includes('BETA'))
  })

  it('produces valid PDF binary bytes via pdfmake', async () => {
    const doc = pageSchema.node('doc', null, [
      pageSchema.node('title', null, pageSchema.text('Real PDF')),
      paragraph('Hello £100 — world'),
      pageSchema.node('codeBlock', null, pageSchema.text('console.log("ok → ✓")')),
    ])
    const def = buildPdfDocument({
      doc,
      breadcrumb: ['Personal'],
      subpages: [],
      exportedAt: FIXED_DATE,
    })
    const bytes = await renderPdf(def)
    const header = new TextDecoder().decode(bytes.slice(0, 5))
    assert.equal(header, '%PDF-')
    assert.ok(bytes.byteLength > 500)
  })
})

describe('ZIP archive builder', () => {
  it('computes standard IEEE CRC-32', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
  })

  it('builds a valid PKZIP archive with UTF-8 filenames', () => {
    const bytes = buildZip(
      [
        { path: 'Project/Project.pdf', data: new TextEncoder().encode('%PDF-1.7\nhello') },
        { path: 'Project/Café — Notes.pdf', data: new TextEncoder().encode('%PDF-1.7\nworld') },
      ],
      FIXED_DATE,
    )
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // Local file header signature at start
    assert.equal(view.getUint32(0, true), 0x04034b50)
    // UTF-8 flag bit 11 set
    assert.equal(view.getUint16(6, true), 0x0800)
    // End of central directory signature at end
    const eocd = bytes.byteLength - 22
    assert.equal(view.getUint32(eocd, true), 0x06054b50)
    assert.equal(view.getUint16(eocd + 10, true), 2)
  })
})

describe('Dexie export loader', () => {
  const userId = `export-test-${Date.now()}`

  after(async () => {
    releaseAll()
    await closeDatabase()
  })

  it('loads a page and its subpages with breadcrumbs without mutating legacy docs', async () => {
    const db = openDatabase(userId)
    await db.workspaces.put({
      id: 'pages',
      name: 'Personal',
      createdAt: 1,
      updatedAt: 1,
      serverUpdatedAt: 1,
      deletedAt: 0,
      purgedAt: 0,
      stateToken: 'v1',
      dirty: 0,
      dirtyFields: [],
    })

    const parentId = await createPage({ workspaceId: 'pages', title: 'Trips' })
    const childId = await createPage({ workspaceId: 'pages', parentId, title: 'Japan' })
    await whenPersisted()

    // Inject a legacy taskList into the child doc and verify export reads it
    // without mutating the live Y.Doc.
    const childHandle = await openDoc(childId)
    childHandle.doc.transact(() => {
      const fragment = childHandle.doc.getXmlFragment(DOC_FIELD)
      const list = new Y.XmlElement('taskList')
      const item = new Y.XmlElement('taskItem')
      const para = new Y.XmlElement('paragraph')
      para.insert(0, [new Y.XmlText('Pack passport')])
      item.insert(0, [para])
      list.insert(0, [item])
      fragment.insert(fragment.length, [list])
    })
    await whenPersisted()

    const converted = yDocToProseMirror(childHandle.doc)
    assert.ok(converted.textContent.includes('Pack passport'))
    // Live Y.Doc still retains the original element untouched by export.
    const rawNames = childHandle.doc
      .getXmlFragment(DOC_FIELD)
      .toArray()
      .map((node) => (node instanceof Y.XmlElement ? node.nodeName : ''))
    assert.ok(rawNames.includes('taskList'))

    const loaded = await loadExportPages(parentId)
    assert.equal(loaded.archiveName, 'Trips.zip')
    assert.deepEqual(
      loaded.pages.map((item) => ({ path: item.zipPath, breadcrumb: item.breadcrumb })),
      [
        { path: 'Trips/Trips.pdf', breadcrumb: ['Personal'] },
        { path: 'Trips/Japan.pdf', breadcrumb: ['Personal', 'Trips'] },
      ],
    )
    assert.deepEqual(loaded.pages[0].subpages, [{ title: 'Japan', children: [] }])
  })

  it('rejects exporting when a remote subpage has not synced yet', async () => {
    const db = openDatabase(userId)
    const parentId = await createPage({ workspaceId: 'pages', title: 'Pending Parent' })
    const remoteChildId = 'remote-child-unfetched'
    await db.pages.put({
      ...row(remoteChildId, 'Remote Note', parentId, 'z', 'pages'),
      origin: 'remote',
    })
    await db.docStates.put({
      pageId: remoteChildId,
      snapshot: new Uint8Array(),
      version: 0,
      dirty: 0,
      edits: 0,
    })

    await assert.rejects(() => loadExportPages(parentId), /hasn’t finished syncing/)
  })

  it('uses freshly typed in-memory titles before the editor debounce writes to Dexie', async () => {
    const pageId = await createPage({ workspaceId: 'pages', title: 'Old Title' })
    await whenPersisted()

    const handle = await openDoc(pageId)
    handle.doc.transact(() => {
      const titleNode = handle.doc.getXmlFragment(DOC_FIELD).get(0) as Y.XmlElement
      titleNode.delete(0, titleNode.length)
      titleNode.insert(0, [new Y.XmlText('Fresh Title')])
    })

    const loaded = await loadExportPages(pageId)
    assert.equal(loaded.archiveName, 'Fresh Title.zip')
    assert.equal(loaded.pages[0].zipPath, 'Fresh Title.pdf')
  })
})
