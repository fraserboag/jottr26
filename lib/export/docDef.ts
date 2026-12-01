import type { Node as PMNode } from '@tiptap/pm/model'
import { TableMap } from '@tiptap/pm/tables'
import type {
  Content,
  ContentTable,
  ContentText,
  CustomTableLayout,
  Decoration,
  TableCell,
  TDocumentDefinitions,
} from 'pdfmake/interfaces'
import { columnTotals, formatMoney } from '@/components/editor/extensions/finance'
import { ACCORDION, ACCORDION_BODY, ACCORDION_TITLE } from '@/components/editor/extensions/accordion'
import { SUBPAGES, SUBPAGES_DEFAULT_TITLE, SUBPAGES_TITLE } from '@/components/editor/extensions/subpages'
import { resolveLink } from '@/lib/util/links'

/** Light-mode Jottr palette, matching app/globals.css regardless of dark mode. */
const INK = '#2c2c2c'
const MUTED = '#5f5e58'
const FAINT = '#91918d'
const SUNKEN = '#f9f8f6'
const LINE = '#e9e8e4'
const LINE_STRONG = '#dcdbd6'
const ACCENT = '#646db9'

const BODY_FONT = 'Roboto'
const MONO_FONT = 'Courier'
const DEFAULT_BASE_URL = 'https://jottr.local/app'

export interface SubpageGroup {
  title: string
  children: string[]
}

export interface PdfPageInput {
  /** ProseMirror document node (starting with `title`). */
  doc: PMNode
  /** Fallback page title from metadata if the title node is empty. */
  fallbackTitle?: string
  /** Breadcrumb segments above this page, e.g. ['Personal', 'Projects']. */
  breadcrumb: readonly string[]
  /** Live child/grandchild titles for any `subpages` blocks in the page. */
  subpages: readonly SubpageGroup[]
  /** Timestamp shown in the header metadata line. */
  exportedAt: Date
  /** App origin used to distinguish internal page links from external URLs. */
  baseUrl?: string
}

/** Characters supported by PDF Standard 14 Courier (WinAnsi / CP-1252). */
const WINANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
  0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
])

function isWinAnsiChar(code: number): boolean {
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || code === 0x0a || code === 0x0d || WINANSI_EXTRAS.has(code)
}

/** Splits monospace text into Courier (WinAnsi) runs and Roboto fallbacks so
 *  non-Latin symbols or emoji inside code never disappear. */
function monoSpans(text: string, extra: Partial<ContentText>): ContentText[] {
  const normalized = text.replace(/\t/g, '  ')
  const runs: ContentText[] = []
  let buf = ''
  let useMono: boolean | null = null

  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0
    const canMono = code <= 0xffff && isWinAnsiChar(code)
    if (useMono !== null && canMono !== useMono && buf) {
      runs.push({ ...extra, text: buf, font: useMono ? MONO_FONT : BODY_FONT })
      buf = ''
    }
    useMono = canMono
    buf += ch
  }
  if (buf) {
    runs.push({ ...extra, text: buf, font: useMono ? MONO_FONT : BODY_FONT })
  }
  return runs
}

const DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export function formatExportDate(date: Date): string {
  return DATE_FORMATTER.format(date)
}

function boxLayout(paddingX: number, paddingTop: number, paddingBottom: number = paddingTop): CustomTableLayout {
  return {
    fillColor: () => SUNKEN,
    hLineColor: () => LINE,
    vLineColor: () => LINE,
    hLineWidth: () => 0.75,
    vLineWidth: () => 0.75,
    paddingLeft: () => paddingX,
    paddingRight: () => paddingX,
    paddingTop: () => paddingTop,
    paddingBottom: () => paddingBottom,
  }
}

// Bottom padding accounts for the 3pt bottom margin of the last paragraph inside.
const CALLOUT_LAYOUT = boxLayout(14, 11, 8)
const CODE_LAYOUT = boxLayout(12, 9)

const DIVIDER_LAYOUT: CustomTableLayout = {
  hLineColor: () => LINE_STRONG,
  hLineWidth: (i) => (i === 0 ? 0.75 : 0),
  vLineWidth: () => 0,
  paddingLeft: () => 0,
  paddingRight: () => 0,
  paddingTop: () => 0,
  paddingBottom: () => 0,
}

const TABLE_LAYOUT: CustomTableLayout = {
  hLineColor: () => LINE_STRONG,
  vLineColor: () => LINE_STRONG,
  hLineWidth: () => 0.75,
  vLineWidth: () => 0.75,
  paddingLeft: () => 7,
  paddingRight: () => 7,
  paddingTop: () => 5,
  paddingBottom: () => 5,
}

interface RenderContext {
  subpages: readonly SubpageGroup[]
  baseUrl: string
}

function renderInline(parent: PMNode, ctx: RenderContext): ContentText[] {
  const runs: ContentText[] = []
  parent.forEach((child) => {
    if (child.type.name === 'hardBreak') {
      runs.push({ text: '\n' })
      return
    }
    if (!child.isText || !child.text) return

    const style: Partial<ContentText> = {}
    const decorations: Decoration[] = []
    let isCode = false

    for (const mark of child.marks) {
      switch (mark.type.name) {
        case 'bold':
          style.bold = true
          break
        case 'italic':
          style.italics = true
          break
        case 'underline':
          decorations.push('underline')
          break
        case 'strike':
          decorations.push('lineThrough')
          break
        case 'code':
          isCode = true
          break
        case 'link': {
          const href = typeof mark.attrs.href === 'string' ? mark.attrs.href : ''
          const resolved = resolveLink(href, ctx.baseUrl)
          if (resolved?.kind === 'external') {
            style.link = resolved.href
            style.color = ACCENT
            decorations.push('underline')
          }
          break
        }
      }
    }

    if (decorations.length === 1) style.decoration = decorations[0]
    else if (decorations.length > 1) style.decoration = [...new Set(decorations)]

    if (isCode) {
      runs.push(
        ...monoSpans(child.text, {
          ...style,
          fontSize: 9.2,
          background: SUNKEN,
        }),
      )
    } else {
      runs.push({ ...style, text: child.text })
    }
  })
  return runs
}

function isBlankParagraph(node: PMNode): boolean {
  return node.type.name === 'paragraph' && node.content.size === 0
}

function renderParagraph(node: PMNode, ctx: RenderContext, margin: [number, number, number, number] = [0, 0, 0, 3]): Content {
  const runs = renderInline(node, ctx)
  if (runs.length === 0) {
    return { text: '\u00A0', margin }
  }
  return { text: runs, margin }
}

function renderHeading(node: PMNode, ctx: RenderContext): Content {
  const runs = renderInline(node, ctx)
  return {
    text: runs.length > 0 ? runs : '\u00A0',
    fontSize: 12.5,
    bold: true,
    lineHeight: 1.45,
    headlineLevel: 1,
    margin: [0, 6, 0, 3],
  }
}

function renderList(node: PMNode, ctx: RenderContext, nested: boolean): Content {
  const items: Content[] = []
  node.forEach((listItem) => {
    const blocks: Content[] = []
    listItem.forEach((child) => {
      if (child.type.name === 'paragraph') {
        blocks.push(renderParagraph(child, ctx, [0, 0, 0, 1]))
      } else if (child.type.name === 'bulletList' || child.type.name === 'orderedList') {
        blocks.push(renderList(child, ctx, true))
      } else {
        const rendered = renderBlock(child, ctx)
        if (rendered) blocks.push(rendered)
      }
    })
    if (blocks.length === 0) items.push({ text: '' })
    else if (blocks.length === 1) items.push(blocks[0])
    else items.push({ stack: blocks })
  })

  const margin: [number, number, number, number] = nested ? [0, 1, 0, 1] : [0, 2, 0, 5]
  if (node.type.name === 'orderedList') {
    const start = typeof node.attrs.start === 'number' && node.attrs.start !== 1 ? node.attrs.start : undefined
    return { ol: items, ...(start !== undefined ? { start } : {}), margin }
  }
  return { ul: items, margin }
}

function renderBox(children: Content[], margin: [number, number, number, number] = [0, 5, 0, 6]): ContentTable {
  const stack = children.length > 0 ? children : [{ text: '\u00A0' }]
  return {
    table: {
      widths: ['*'],
      body: [[{ stack }]],
    },
    layout: CALLOUT_LAYOUT,
    margin,
  }
}

function renderCallout(node: PMNode, ctx: RenderContext): Content {
  const children = renderChildren(node, ctx, { trimTrailingBlank: true })
  return renderBox(children)
}

function renderAccordion(node: PMNode, ctx: RenderContext): Content {
  const parts: Content[] = []
  const titleNode = node.maybeChild(0)
  const bodyNode = node.maybeChild(1)

  if (titleNode && titleNode.type.name === ACCORDION_TITLE) {
    const runs = renderInline(titleNode, ctx)
    const isTitleStyle = Boolean(titleNode.attrs.title)
    parts.push({
      text: runs.length > 0 ? runs : [{ text: 'Title', color: FAINT }],
      ...(isTitleStyle ? { fontSize: 12.5, bold: true, lineHeight: 1.45 } : {}),
      margin: isTitleStyle ? [0, 6, 0, 3] : [0, 0, 0, 3],
    })
  }

  // Always expand accordion content so folded notes are never lost in an archive.
  if (bodyNode && bodyNode.type.name === ACCORDION_BODY) {
    const bodyBlocks = renderChildren(bodyNode, ctx, { trimTrailingBlank: true })
    parts.push(...bodyBlocks)
  }

  return { stack: parts }
}

function renderCodeBlock(node: PMNode): Content {
  const raw = node.textContent
  const text: Content = raw
    ? {
        text: monoSpans(raw, { fontSize: 8.8, lineHeight: 1.45 }),
        preserveLeadingSpaces: true,
      }
    : { text: '\u00A0', font: MONO_FONT, fontSize: 8.8 }

  return {
    table: {
      widths: ['*'],
      body: [[text]],
    },
    layout: CODE_LAYOUT,
    margin: [0, 5, 0, 6],
  }
}

function renderDivider(): Content {
  return {
    table: {
      widths: ['*'],
      body: [[{ text: '', margin: [0, 0, 0, 0] }]],
    },
    layout: DIVIDER_LAYOUT,
    margin: [0, 7, 0, 7],
  }
}

function renderSubpages(node: PMNode, ctx: RenderContext): Content {
  const parts: Content[] = []
  const headingNode = node.firstChild?.type.name === SUBPAGES_TITLE ? node.firstChild : null
  const isTitleStyle = Boolean(headingNode?.attrs.title)
  const headingRuns = headingNode ? renderInline(headingNode, ctx) : [{ text: SUBPAGES_DEFAULT_TITLE, bold: true }]

  parts.push({
    text: headingRuns.length > 0 ? headingRuns : [{ text: SUBPAGES_DEFAULT_TITLE, bold: true }],
    ...(isTitleStyle ? { fontSize: 12.5, bold: true, lineHeight: 1.45 } : {}),
    margin: [0, 5, 0, 3],
  })

  const depth = node.attrs.depth === 2 ? 2 : 1
  const boxChildren: Content[] = []

  if (ctx.subpages.length === 0) {
    boxChildren.push({ text: 'No subpages yet', color: FAINT })
  } else if (depth === 2) {
    ctx.subpages.forEach((group, index) => {
      boxChildren.push({
        text: (group.title || 'Untitled').toUpperCase(),
        fontSize: 8,
        bold: true,
        color: FAINT,
        margin: [0, index === 0 ? 0 : 8, 0, 2],
      })
      if (group.children.length > 0) {
        boxChildren.push({
          ul: group.children.map((title) => ({ text: title || 'Untitled', color: MUTED })),
          margin: [0, 0, 0, 2],
        })
      }
    })
  } else {
    boxChildren.push({
      ul: ctx.subpages.map((group) => ({ text: group.title || 'Untitled', color: MUTED })),
      margin: [0, 0, 0, 0],
    })
  }

  parts.push(renderBox(boxChildren, [0, 0, 0, 6]))
  return { stack: parts }
}

function tableColumnWidths(table: PMNode, width: number): Array<string | '*'> {
  const map = TableMap.get(table)
  const pixels = new Array<number | null>(width).fill(null)

  for (let row = 0; row < map.height; row += 1) {
    let seenRow = new Set<number>()
    for (let col = 0; col < width; col += 1) {
      const offset = map.map[row * width + col]
      if (seenRow.has(offset)) continue
      seenRow.add(offset)
      const cell = table.nodeAt(offset)
      const colwidth = cell?.attrs.colwidth as number[] | null | undefined
      if (!Array.isArray(colwidth)) continue
      for (let i = 0; i < colwidth.length && col + i < width; i += 1) {
        if (pixels[col + i] === null && typeof colwidth[i] === 'number' && colwidth[i] > 0) {
          pixels[col + i] = colwidth[i]
        }
      }
    }
    seenRow = new Set<number>()
  }

  if (pixels.every((value) => value === null)) {
    return new Array<string | '*'>(width).fill('*')
  }

  const sized = pixels.filter((value): value is number => value !== null)
  const fallback = sized.reduce((sum, v) => sum + v, 0) / sized.length
  const resolved = pixels.map((value) => value ?? fallback)
  const total = resolved.reduce((sum, v) => sum + v, 0)
  return resolved.map((value) => `${((value / total) * 100).toFixed(2)}%`)
}

function renderCellContent(cell: PMNode, ctx: RenderContext, alignRight: boolean, bold: boolean): Content {
  const blocks: Content[] = []
  cell.forEach((child) => {
    if (child.type.name === 'paragraph') {
      const runs = renderInline(child, ctx)
      blocks.push({
        text: runs.length > 0 ? runs : '',
        ...(alignRight ? { alignment: 'right' as const } : {}),
        ...(bold ? { bold: true } : {}),
      })
    } else {
      const rendered = renderBlock(child, ctx)
      if (rendered) blocks.push(rendered)
    }
  })

  if (blocks.length === 0) return { text: '' }
  if (blocks.length === 1) return blocks[0]
  return { stack: blocks }
}

function renderTable(node: PMNode, ctx: RenderContext): Content {
  const map = TableMap.get(node)
  if (map.width === 0 || map.height === 0) return { text: '' }

  const isFinance = Boolean(node.attrs.finance)
  const moneyOffsets = new Set<number>()
  const totals = isFinance
    ? columnTotals(node, (_cell, offset) => {
        moneyOffsets.add(offset)
      })
    : null

  const seen = new Set<number>()
  const body: TableCell[][] = []
  let firstRowIsHeader = true

  for (let row = 0; row < map.height; row += 1) {
    const cells: TableCell[] = []
    for (let col = 0; col < map.width; col += 1) {
      const offset = map.map[row * map.width + col]
      if (seen.has(offset)) {
        // Placeholder required by pdfmake for colspan/rowspan slots.
        cells.push({})
        continue
      }
      seen.add(offset)

      const cell = node.nodeAt(offset)
      if (!cell) {
        cells.push({ text: '' })
        continue
      }

      const isHeader = cell.type.name === 'tableHeader'
      if (row === 0 && !isHeader) firstRowIsHeader = false

      const isMoney = moneyOffsets.has(offset)
      const content = renderCellContent(cell, ctx, isMoney, isHeader)
      const colSpan = typeof cell.attrs.colspan === 'number' && cell.attrs.colspan > 1 ? cell.attrs.colspan : undefined
      const rowSpan = typeof cell.attrs.rowspan === 'number' && cell.attrs.rowspan > 1 ? cell.attrs.rowspan : undefined

      const tableCell: TableCell = {
        ...(typeof content === 'object' ? content : { text: content }),
        ...(isHeader ? { fillColor: SUNKEN } : {}),
        ...(colSpan ? { colSpan } : {}),
        ...(rowSpan ? { rowSpan } : {}),
      }
      cells.push(tableCell)
    }
    body.push(cells)
  }

  if (totals) {
    const totalCells: TableCell[] = totals.map((total, col) => {
      if (total !== null) {
        return {
          text: formatMoney(total),
          alignment: 'right',
          bold: true,
          color: MUTED,
          fillColor: SUNKEN,
        }
      }
      return {
        text: col === 0 ? 'Total' : '',
        bold: true,
        color: MUTED,
        fillColor: SUNKEN,
      }
    })
    body.push(totalCells)
  }

  return {
    table: {
      headerRows: firstRowIsHeader ? 1 : 0,
      dontBreakRows: true,
      widths: tableColumnWidths(node, map.width),
      body,
    },
    layout: TABLE_LAYOUT,
    fontSize: 9.5,
    margin: [0, 6, 0, 7],
  }
}

function renderBlock(node: PMNode, ctx: RenderContext): Content | null {
  switch (node.type.name) {
    case 'paragraph':
      return renderParagraph(node, ctx)
    case 'heading':
      return renderHeading(node, ctx)
    case 'bulletList':
    case 'orderedList':
      return renderList(node, ctx, false)
    case 'callout':
      return renderCallout(node, ctx)
    case ACCORDION:
      return renderAccordion(node, ctx)
    case 'codeBlock':
      return renderCodeBlock(node)
    case 'horizontalRule':
      return renderDivider()
    case 'table':
      return renderTable(node, ctx)
    case SUBPAGES:
      return renderSubpages(node, ctx)
    default: {
      const text = node.textContent
      return text ? { text, margin: [0, 0, 0, 3] } : null
    }
  }
}

function renderChildren(parent: PMNode, ctx: RenderContext, options?: { trimTrailingBlank?: boolean }): Content[] {
  const nodes: PMNode[] = []
  parent.forEach((child) => nodes.push(child))

  if (options?.trimTrailingBlank) {
    while (nodes.length > 0 && isBlankParagraph(nodes[nodes.length - 1])) {
      nodes.pop()
    }
  }

  const out: Content[] = []
  for (const node of nodes) {
    const rendered = renderBlock(node, ctx)
    if (rendered) out.push(rendered)
  }
  return out
}

/** Converts a Jottr ProseMirror document into a pdfmake document definition.
 *  Pure and Node-runnable so every block type can be unit tested directly. */
export function buildPdfDocument(input: PdfPageInput): TDocumentDefinitions {
  const ctx: RenderContext = {
    subpages: input.subpages,
    baseUrl: input.baseUrl ?? DEFAULT_BASE_URL,
  }

  const content: Content[] = []

  // Breadcrumb + export date metadata line.
  const crumbs = input.breadcrumb.map((part) => part.trim() || 'Untitled').filter(Boolean)
  const dateLabel = `Exported ${formatExportDate(input.exportedAt)}`
  const metaText = crumbs.length > 0 ? `${crumbs.join(' / ')}  ·  ${dateLabel}` : dateLabel
  content.push({
    text: metaText,
    fontSize: 8.5,
    color: FAINT,
    margin: [0, 0, 0, 10],
  })

  // Page title (node 0 in Jottr's schema).
  const first = input.doc.firstChild
  const titleText =
    (first?.type.name === 'title' ? first.textContent.trim() : '') ||
    input.fallbackTitle?.trim() ||
    ''

  content.push({
    text: titleText || 'Untitled',
    fontSize: 22,
    bold: true,
    lineHeight: 1.2,
    color: titleText ? INK : FAINT,
    margin: [0, 0, 0, 16],
  })

  // Body blocks (everything after the title node), trimming trailing empty paragraphs.
  const bodyNodes: PMNode[] = []
  input.doc.forEach((child, _offset, index) => {
    if (index === 0 && child.type.name === 'title') return
    bodyNodes.push(child)
  })
  while (bodyNodes.length > 0 && isBlankParagraph(bodyNodes[bodyNodes.length - 1])) {
    bodyNodes.pop()
  }

  for (const node of bodyNodes) {
    const rendered = renderBlock(node, ctx)
    if (rendered) content.push(rendered)
  }

  return {
    info: {
      title: titleText || 'Untitled',
      creator: 'Jottr',
    },
    pageSize: 'A4',
    pageMargins: [54, 50, 54, 50],
    defaultStyle: {
      font: BODY_FONT,
      fontSize: 10.5,
      lineHeight: 1.55,
      color: INK,
    },
    pageBreakBefore: (currentNode, { getFollowingNodesOnPage, getNodesOnNextPage, getPreviousNodesOnPage }) =>
      currentNode.headlineLevel === 1 &&
      getPreviousNodesOnPage().length > 0 &&
      getFollowingNodesOnPage().length === 0 &&
      getNodesOnNextPage().length > 0,
    footer: (currentPage, pageCount) =>
      pageCount > 1
        ? {
            text: `${currentPage} / ${pageCount}`,
            alignment: 'right',
            fontSize: 8.5,
            color: FAINT,
            margin: [54, 16, 54, 0],
          }
        : { text: '' },
    content,
  }
}
