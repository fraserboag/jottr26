import { findParentNodeClosestToPos, InputRule, mergeAttributes, Node } from '@tiptap/core'
import { Fragment, type Node as PMNode, type ResolvedPos, type Schema } from '@tiptap/pm/model'
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from '@tiptap/pm/state'
import type { EditorView, NodeView, ViewMutationRecord } from '@tiptap/pm/view'
import {
  backspaceHeading,
  isBlankBody,
  isEmptyParagraph,
  newLineBeforeHeading,
  openLineAt,
  pm,
  removeBlockToAbove,
  replacingSelection,
  titleStyleAttribute,
} from './helpers'
import { nestedList, newFirstItem } from './lists'

/** An accordion: a heading line that owns a box beneath it, which folds away.
 *
 *  The heading is an ordinary line of body text, formatted however it is
 *  written — plain, bold, italic — so a line can be turned into an accordion,
 *  or back, without it looking like a different kind of block. What it adds is
 *  the box below and the chevron that opens and shuts it. It can stand on the
 *  page or be the first line of a list item.
 *
 *  One attribute, `open`, and it lives in the document. That makes a folded
 *  section stay folded across reloads and page switches, and it means folding
 *  one on a phone folds it on the laptop too: it rides the CRDT like any other
 *  edit. It is kept off the undo stack, since opening a box is not something
 *  anyone expects Cmd-Z to take back. */

export const ACCORDION = 'accordion'
export const ACCORDION_TITLE = 'accordionTitle'
export const ACCORDION_BODY = 'accordionBody'

/** A fresh, open accordion whose heading holds the given inline content, over
 *  a box with one empty line in it. */
function build(schema: Schema, inline: Fragment, title: boolean) {
  const { accordion, accordionTitle, accordionBody, paragraph } = schema.nodes
  return accordion.create(null, [accordionTitle.create({ title }, inline), accordionBody.create(null, paragraph.create())])
}

/** Turn the paragraph or Title the caret is in into an accordion, keeping its
 *  text as the heading, drawn as a Title if it was one, and the caret where it
 *  was in that text. */
export function makeAccordion(): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection
    const paragraph = $from.parent
    if (!['paragraph', 'heading'].includes(paragraph.type.name) || !$from.sameParent($to)) return false

    const start = $from.before()
    const index = $from.index(-1)
    const node = build(state.schema, paragraph.content, paragraph.type.name === 'heading')
    if (!$from.node(-1).canReplaceWith(index, index + 1, node.type)) return false

    if (dispatch) {
      const tr = state.tr.replaceWith(start, $from.after(), node)
      // Into the heading, two levels down: accordion, then its title.
      tr.setSelection(TextSelection.create(tr.doc, start + 2 + $from.parentOffset))
      // A heading comes in bold on the page, where it heads a section, and
      // plain as the first line of a list item, where it sits among the other
      // items' lines. One drawn as a Title is left as it is.
      const bold = state.schema.marks.bold
      if (bold && !node.child(0).attrs.title) {
        const from = start + 2
        const to = from + node.child(0).content.size
        if ($from.node(-1).type.name === 'listItem') {
          tr.removeMark(from, to, bold)
        } else if (to > from) {
          tr.addMark(from, to, bold.create())
        } else {
          tr.setStoredMarks([bold.create()])
        }
      }
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

/** The accordion around the selection, if there is one, with its position. */
function findAccordion($pos: ResolvedPos) {
  return findParentNodeClosestToPos($pos, (node) => node.type.name === ACCORDION) ?? null
}

/** Put an accordion back to plain blocks: the heading becomes a paragraph and
 *  whatever the box held follows it on the page. A box holding nothing but an
 *  empty line leaves nothing behind. */
export function unwrapAccordion(): Command {
  return (state, dispatch) => {
    const found = findAccordion(state.selection.$from)
    if (!found) return false

    if (dispatch) {
      const { node, pos } = found
      const [title, body] = [node.child(0), node.child(1)]
      // A heading drawn as a Title goes back to being one.
      const { heading, paragraph } = state.schema.nodes
      const blocks: PMNode[] = [(title.attrs.title && heading ? heading : paragraph).create(null, title.content)]
      if (!isBlankBody(body)) body.forEach((child) => blocks.push(child))
      // Except as the first line of a list item, which has to be a plain one.
      const $pos = state.doc.resolve(pos)
      if (!$pos.parent.canReplace($pos.index(), $pos.index() + 1, Fragment.from(blocks))) {
        blocks[0] = paragraph.create(null, title.content)
      }

      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, blocks)
      tr.setSelection(TextSelection.create(tr.doc, pos + 1))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

/** Onto a new line straight after an accordion. When the accordion is the
 *  first line of a list item, that is what Enter makes at the end of an
 *  item's first line: a new first item of the ones nested under it, or the
 *  next item of the list when there are none. Anywhere else it is a new line
 *  below. False where no line can go. */
export function newLineAfter(tr: Transaction, after: number) {
  const $after = tr.doc.resolve(after)
  const parent = $after.parent
  const paragraph = tr.doc.type.schema.nodes.paragraph

  if ($after.index() === 1 && nestedList(parent)) {
    newFirstItem(tr, after)
    return true
  }

  if (parent.type.name === 'listItem' && $after.index() === 1) {
    tr.insert(after, paragraph.create()).split(after, 1, [{ type: parent.type, attrs: parent.attrs }])
    // Past the item's close, the new item's open and the paragraph's.
    tr.setSelection(TextSelection.create(tr.doc, after + 3))
    return true
  }

  if (!parent.canReplaceWith($after.index(), $after.index(), paragraph)) return false
  tr.insert(after, paragraph.create())
  tr.setSelection(TextSelection.create(tr.doc, after + 1))
  return true
}

/** Enter at the start of a heading: a blank line above the accordion.
 *  Elsewhere in the heading: down into the box, onto a fresh line of its own.
 *
 *  The same thing Enter does in the page title, for the same reason — the
 *  heading names what comes next, so Enter goes to write it. A folded box is
 *  stepped over instead: its contents are put away, so Enter is a new line
 *  below it, as it would be after any other line — or the next item, in a
 *  list. Over selected words, the words go first, since the heading can't
 *  be split. */
export function enterAccordionBody(): Command {
  return replacingSelection((state, dispatch) => {
    const { $from, empty } = state.selection
    if (!empty || $from.parent.type.name !== ACCORDION_TITLE) return false
    if (newLineBeforeHeading(state, dispatch)) return true

    const accordion = $from.node(-1)
    if (!accordion.attrs.open) {
      const tr = state.tr
      if (!newLineAfter(tr, $from.after(-1))) return false
      if (dispatch) dispatch(tr.scrollIntoView())
      return true
    }

    // Past the heading and into the box.
    return openLineAt(state, dispatch, $from.after() + 1)
  })
}

/** Enter, on an empty last line of the box: out of the accordion, onto a new
 *  line below it, or the next item when the accordion heads a list item.
 *
 *  Everywhere else in the box Enter is a new line, as it is on the page. The
 *  blank last line is the way out, as it is at the end of a list. The line is
 *  taken with you unless it is the box's only one, which has to stay. */
export function leaveAccordion(): Command {
  return leaveBox(ACCORDION_BODY, 2)
}

/** Enter, on an empty last line held directly by a `body` node: out of the
 *  box `boxDepth` levels up — the body itself, or the node around it — onto a
 *  new line below it. The line goes too, unless it is the body's only one. */
export function leaveBox(body: string, boxDepth: number): Command {
  return (state, dispatch) => {
    const { $from, empty } = state.selection
    if (!empty || $from.depth <= boxDepth || !isEmptyParagraph($from.parent)) return false
    const holder = $from.node(-1)
    if (holder.type.name !== body || $from.index(-1) !== holder.childCount - 1) return false

    const tr = state.tr
    if (holder.childCount > 1) tr.delete($from.before(), $from.after())
    if (!newLineAfter(tr, tr.mapping.map($from.after(-boxDepth)))) return false
    if (dispatch) dispatch(tr.scrollIntoView())
    return true
  }
}

/** Backspace, at the very start of a heading: up to the end of the line
 *  above, as Backspace would go from any line there is nothing to join into.
 *
 *  An empty heading goes too, as an empty line would, and the accordion with
 *  it — what was in the box stays, back on the page. The way back out of one
 *  opened with '>'. One with words in it is left alone, rather than unmaking a
 *  block that has been written in. */
export function backspaceAccordion(): Command {
  return backspaceHeading(ACCORDION_TITLE, (state, dispatch, pos, accordion) => {
    const body = accordion.child(1)
    const blocks: PMNode[] = []
    if (!isBlankBody(body)) body.forEach((child) => blocks.push(child))

    // Where the page or a list item can't be left without a line here — the
    // item's first line, the page's only one — the empty heading stays as
    // one, with the caret on it.
    return (
      removeBlockToAbove(state, dispatch, pos, pos + accordion.nodeSize, blocks) ||
      unwrapAccordion()(state, dispatch)
    )
  })
}

/** Backspace, at the very start of the box: up to the end of the heading, so
 *  the next press carries on deleting there, the way it would if the heading
 *  were the line above.
 *
 *  The line you were on stays in the box, since pulling it into the heading
 *  would make body text into heading text. An empty one goes, unless it is
 *  the box's only line, which has to stay. A Title counts once it has words
 *  in it; an empty one is left to Backspace's usual turning it back into a
 *  line. */
export function backspaceIntoHeading(): Command {
  return (state, dispatch) => {
    const { $from, empty } = state.selection
    const { parent } = $from
    const line = parent.type.name === 'paragraph' || (parent.type.name === 'heading' && parent.content.size > 0)
    if (!empty || $from.parentOffset > 0 || $from.depth < 3 || !line) return false
    const body = $from.node(-1)
    if (body.type.name !== ACCORDION_BODY || $from.index(-1) !== 0) return false

    if (dispatch) {
      // The body starts straight after the heading closes.
      const titleEnd = $from.before(-1) - 1
      const tr = state.tr
      if ($from.parent.content.size === 0 && body.childCount > 1) tr.delete($from.before(), $from.after())
      tr.setSelection(TextSelection.create(tr.doc, titleEnd))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

/** Backspace, at the start of a line straight after a folded accordion: up to
 *  the end of its heading. Joining the line on, as Backspace would after any
 *  other block, would put it at the bottom of the folded box, out of sight. An
 *  empty line goes, as it would anywhere; one with words in it stays. */
export function backspaceAfterFolded(): Command {
  return (state, dispatch) => {
    const { $from, empty } = state.selection
    if (!empty || $from.parentOffset > 0 || !['paragraph', 'heading'].includes($from.parent.type.name)) return false
    const container = $from.node(-1)
    const index = $from.index(-1)
    const before = index > 0 ? container.child(index - 1) : null
    if (before?.type.name !== ACCORDION || before.attrs.open) return false

    if (dispatch) {
      const pos = $from.before() - before.nodeSize
      const tr = state.tr
      if ($from.parent.content.size === 0 && container.canReplace(index, index + 1, Fragment.empty)) {
        tr.delete($from.before(), $from.after())
      }
      tr.setSelection(TextSelection.create(tr.doc, pos + before.child(0).nodeSize))
      dispatch(tr.scrollIntoView())
    }
    return true
  }
}

/** Open or fold the accordion at a position. Folding one with the caret inside
 *  its box brings the caret up to the end of the heading, rather than leaving
 *  it somewhere nobody can see. */
export function setAccordionOpen(pos: number, open: boolean): Command {
  return (state, dispatch) => {
    const node = state.doc.nodeAt(pos)
    if (node?.type.name !== ACCORDION) return false
    if (dispatch) {
      const tr = state.tr.setNodeAttribute(pos, 'open', open).setMeta('addToHistory', false)
      const titleEnd = pos + node.child(0).nodeSize
      const { from, to } = state.selection
      if (!open && to > titleEnd + 1 && from < pos + node.nodeSize) {
        tr.setSelection(TextSelection.create(tr.doc, titleEnd))
      }
      dispatch(tr)
    }
    return true
  }
}

/** A position inside a folded box, if the selection has landed in one. */
function hiddenAccordion($pos: ResolvedPos) {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name !== ACCORDION_BODY) continue
    const accordion = $pos.node(depth - 1)
    if (!accordion.attrs.open) return { accordion, pos: $pos.before(depth - 1) }
  }
  return null
}

/** Arrow keys walk the document, and the document still holds a folded box's
 *  lines. Where the caret would land in one, it goes to the heading when it
 *  came from below and past the accordion when it came from above. */
const skipFolded = new Plugin({
  key: new PluginKey('accordionSkipFolded'),
  appendTransaction(transactions, oldState, state) {
    if (!transactions.some((tr) => tr.selectionSet)) return null
    const { selection } = state
    const hidden = hiddenAccordion(selection.$head)
    if (!hidden) return null

    const { accordion, pos } = hidden
    const titleEnd = pos + accordion.child(0).nodeSize
    // Heading into the box from its own heading is going down, as much as
    // arriving from above the accordion is.
    const fromAbove = oldState.selection.head < selection.head
    const end = pos + accordion.nodeSize
    // Nothing further down to go to: stay on the heading.
    const head = fromAbove ? (Selection.findFrom(state.doc.resolve(end), 1, true)?.head ?? titleEnd) : titleEnd
    // A selection being extended with Shift keeps its anchor and moves on
    // past the box, rather than collapsing to a caret. A block selected in
    // the box by an arrow key is not one: its anchor is hidden too, and kept
    // it would select the box's text for the next keystroke to delete.
    const extending = selection instanceof TextSelection && !selection.empty
    const anchor = extending ? selection.anchor : head
    return state.tr.setSelection(TextSelection.create(state.doc, anchor, head))
  },
})

/** The accordion's frame: a chevron to open and fold it, and the heading and
 *  box inside, which ProseMirror draws. */
class AccordionView implements NodeView {
  dom: HTMLElement
  contentDOM: HTMLElement
  private button: HTMLButtonElement
  private localOpen: boolean | null = null

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('div')
    this.dom.dataset.type = ACCORDION

    this.button = document.createElement('button')
    this.button.type = 'button'
    this.button.contentEditable = 'false'
    this.button.className = 'accordion-toggle'
    this.button.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>'
    // Mouse down would move the caret to wherever the button sits first.
    this.button.addEventListener('mousedown', (event) => event.preventDefault())
    this.button.addEventListener('click', (event) => {
      event.preventDefault()
      if (!this.view.editable) {
        const current = this.localOpen ?? Boolean(this.node.attrs.open)
        this.localOpen = !current
        this.render()
        return
      }
      this.localOpen = null
      const pos = this.getPos()
      if (pos === undefined) return
      setAccordionOpen(pos, !this.node.attrs.open)(this.view.state, this.view.dispatch)
    })

    this.contentDOM = document.createElement('div')
    this.contentDOM.className = 'accordion-content'

    this.dom.append(this.button, this.contentDOM)
    // The title is only as wide as its words. The rest of its grid row
    // belongs to the frame, so the browser cannot place a caret there.
    this.dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey
        || event.target !== this.dom || !this.view.editable) return
      const title = this.contentDOM.firstElementChild
      if (!title) return
      const bounds = title.getBoundingClientRect()
      if (event.clientX < bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return
      const pos = this.getPos()
      if (pos === undefined) return

      event.preventDefault()
      this.view.focus()
      const end = pos + this.node.child(0).nodeSize
      this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, end)))
    })
    this.render()
  }

  private render() {
    const open = !this.view.editable && this.localOpen !== null ? this.localOpen : Boolean(this.node.attrs.open)
    this.dom.dataset.open = String(open)
    this.button.setAttribute('aria-expanded', String(open))
    this.button.setAttribute('aria-label', open ? 'Fold section' : 'Open section')
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    const changed = node.attrs.open !== this.node.attrs.open
    this.node = node
    if (changed || this.view.editable) {
      this.localOpen = null
      this.render()
    }
    return true
  }

  /** The button's attributes change under ProseMirror's nose; nothing in it
   *  is document content. */
  ignoreMutation(mutation: ViewMutationRecord) {
    if (mutation.type === 'selection') return false
    return !this.contentDOM.contains(mutation.target)
  }

  stopEvent(event: Event) {
    return event.target instanceof globalThis.Node && this.button.contains(event.target)
  }
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    accordion: {
      /** Turn the current paragraph into an accordion, or an accordion back
       *  into plain blocks. */
      toggleAccordion: () => ReturnType
    }
  }
}

export const AccordionTitle = Node.create({
  name: ACCORDION_TITLE,
  content: 'inline*',
  defining: true,
  // Backspace at the start of the box, or Delete at the end of the heading,
  // would otherwise join the two and pull the accordion apart.
  isolating: true,

  addAttributes() {
    return {
      title: titleStyleAttribute,
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="accordionTitle"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': ACCORDION_TITLE }), 0]
  },
})

export const AccordionBody = Node.create({
  name: ACCORDION_BODY,
  content: 'block+',
  defining: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'div[data-type="accordionBody"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': ACCORDION_BODY }), 0]
  },
})

export const Accordion = Node.create({
  name: ACCORDION,
  group: 'block',
  content: `${ACCORDION_TITLE} ${ACCORDION_BODY}`,
  defining: true,

  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: (element) => element.getAttribute('data-open') !== 'false',
        renderHTML: (attributes) => ({ 'data-open': String(attributes.open) }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="accordion"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': ACCORDION }), 0]
  },

  addNodeView() {
    return ({ node, view, getPos }) => new AccordionView(node, view, getPos)
  },

  addCommands() {
    return {
      // Unwraps only from the accordion's own heading. On a line inside its
      // box, a new accordion goes there, as '> ' makes one.
      toggleAccordion:
        () =>
        ({ state, dispatch }) =>
          state.selection.$from.parent.type.name === ACCORDION_TITLE
            ? unwrapAccordion()(state, dispatch)
            : makeAccordion()(state, dispatch),
    }
  },

  addInputRules() {
    return [
      // '>' then a space, at the start of a line.
      new InputRule({
        find: /^>\s$/,
        handler: ({ state, range, chain }) => {
          // Somewhere an accordion cannot go, the '> ' stays as typed.
          if (!makeAccordion()(state)) return null
          chain()
            .deleteRange(range)
            .command(({ state: next, dispatch }) => makeAccordion()(next, dispatch))
            .run()
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      Enter: pm(this.editor, enterAccordionBody(), leaveAccordion()),
      Backspace: pm(this.editor, backspaceAccordion(), backspaceIntoHeading(), backspaceAfterFolded()),
    }
  },

  addProseMirrorPlugins() {
    return [skipFolded]
  },
})

export const AccordionKit = [Accordion, AccordionTitle, AccordionBody]
