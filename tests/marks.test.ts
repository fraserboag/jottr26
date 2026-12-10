import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Editor, type JSONContent } from '@tiptap/core'
import { Selection, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { FormattingMarks } from '@/components/editor/extensions/marks'
import { headlessEditor } from './editor'

/** A headless editor with the page's marks, the caret at the end of `blocks`.
 *  Which marks a split keeps is the editor's business, not the schema's, so
 *  this needs a real Editor rather than a bare EditorState. */
function editor(...blocks: JSONContent[]) {
  const instance = new Editor({
    element: null,
    extensions: [
      StarterKit.configure({
        undoRedo: false,
        heading: false,
        blockquote: false,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        code: false,
      }),
      ...FormattingMarks,
    ],
    content: { type: 'doc', content: blocks },
  })
  // focus('end') needs a view to move the caret, and this editor has none.
  instance.commands.command(({ tr }) => {
    tr.setSelection(Selection.atEnd(tr.doc))
    return true
  })
  return instance
}

function text(value: string, ...marks: string[]): JSONContent {
  return { type: 'text', text: value, marks: marks.map((type) => ({ type })) }
}

function paragraph(...content: JSONContent[]): JSONContent {
  return { type: 'paragraph', content }
}

/** Type the way a keystroke does, picking up whatever marks are live. */
function type(instance: Editor, value: string) {
  instance.commands.command(({ tr }) => {
    tr.insertText(value)
    return true
  })
}

/** The marks on the text just typed, by name. */
function marksBehindCaret(instance: Editor) {
  const { $from } = instance.state.selection
  return (($from.nodeBefore?.marks ?? []).map((mark) => mark.type.name)).sort()
}

describe('Enter and formatting', () => {
  for (const mark of ['bold', 'italic', 'underline', 'strike', 'code']) {
    it(`starts the next line without ${mark}`, () => {
      const instance = editor(paragraph(text('Heading', mark)))
      instance.commands.splitBlock()
      type(instance, 'plain')
      assert.deepEqual(marksBehindCaret(instance), [])
      instance.destroy()
    })
  }

  it('drops every style at once', () => {
    const instance = editor(paragraph(text('Loud', 'bold', 'italic', 'underline')))
    instance.commands.splitBlock()
    type(instance, 'plain')
    assert.deepEqual(marksBehindCaret(instance), [])
    instance.destroy()
  })

  it('drops a style switched on but not yet typed with', () => {
    const instance = editor(paragraph(text('Before ')))
    instance.commands.setBold()
    instance.commands.splitBlock()
    type(instance, 'plain')
    assert.deepEqual(marksBehindCaret(instance), [])
    instance.destroy()
  })

  it('leaves the line it split from as it was', () => {
    const instance = editor(paragraph(text('Heading', 'bold')))
    instance.commands.splitBlock()
    assert.deepEqual(instance.getJSON().content?.[0], paragraph(text('Heading', 'bold')))
    instance.destroy()
  })

  it('starts the next list item plain', () => {
    const instance = editor({
      type: 'bulletList',
      content: [{ type: 'listItem', content: [paragraph(text('First', 'bold'))] }],
    })
    instance.commands.splitListItem('listItem')
    type(instance, 'plain')
    assert.deepEqual(marksBehindCaret(instance), [])
    instance.destroy()
  })

  it('still keeps typing bold on the same line', () => {
    const instance = editor(paragraph(text('Heading', 'bold')))
    type(instance, ' more')
    assert.deepEqual(marksBehindCaret(instance), ['bold'])
    instance.destroy()
  })
})

/** Simulate typing each character through the editor's real input-rule plugins. */
function typeChars(instance: Editor, chars: string) {
  const view = {
    get state() {
      return instance.state
    },
    dispatch: instance.view.dispatch,
    composing: false,
  }
  for (const ch of chars) {
    const { from, to } = instance.state.selection
    const handled = instance.extensionManager.plugins.some((plugin) =>
      plugin.props.handleTextInput?.call(plugin, view as never, from, to, ch, () => instance.state.tr.insertText(ch, from, to)),
    )
    if (!handled) {
      instance.commands.command(({ tr }) => {
        tr.insertText(ch)
        return true
      })
    }
  }
}

/** Dispatch a synthetic keydown through the editor's real keymap plugins. */
function pressKey(instance: Editor, event: Partial<KeyboardEvent>) {
  const full = {
    key: '',
    code: '',
    keyCode: 0,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...event,
  }
  const view = {
    get state() {
      return instance.state
    },
    dispatch: instance.view.dispatch,
  }
  return instance.extensionManager.plugins.some((plugin) =>
    plugin.props.handleKeyDown?.call(plugin, view as never, full as KeyboardEvent),
  )
}

const SHIFT_TILDE: Partial<KeyboardEvent> = {
  key: '~',
  code: 'Backquote',
  keyCode: 192,
  shiftKey: true,
}

describe('markdown strikethrough', () => {
  it('strikes through text wrapped in single ~ characters and returns to plain text after', () => {
    const instance = editor(paragraph())
    typeChars(instance, '~hello~ after')
    assert.deepEqual(instance.getJSON().content?.[0], paragraph(text('hello', 'strike'), { type: 'text', text: ' after' }))
    instance.destroy()
  })

  it('strikes through multi-word and single-character ~ spans', () => {
    const multi = editor(paragraph())
    typeChars(multi, '~hello world~')
    assert.deepEqual(multi.getJSON().content?.[0], paragraph(text('hello world', 'strike')))
    multi.destroy()

    const single = editor(paragraph())
    typeChars(single, '~a~')
    assert.deepEqual(single.getJSON().content?.[0], paragraph(text('a', 'strike')))
    single.destroy()
  })

  it('preserves preceding text and punctuation before ~...~', () => {
    const instance = editor(paragraph())
    typeChars(instance, 'keep (~gone~)')
    assert.deepEqual(
      instance.getJSON().content?.[0],
      paragraph({ type: 'text', text: 'keep (' }, text('gone', 'strike'), { type: 'text', text: ')' }),
    )
    instance.destroy()
  })

  it('still supports ~~double tilde~~ without firing early on the first closing ~', () => {
    const instance = editor(paragraph())
    typeChars(instance, '~~hello~')
    assert.deepEqual(instance.getJSON().content?.[0], paragraph({ type: 'text', text: '~~hello~' }))
    typeChars(instance, '~')
    assert.deepEqual(instance.getJSON().content?.[0], paragraph(text('hello', 'strike')))
    instance.destroy()
  })

  it('leaves approximation tildes and space-padded tildes plain', () => {
    for (const sample of ['~50 to ~100', '~ hello~', '~hello ~', '~ ~', '~~', '~~~']) {
      const instance = editor(paragraph())
      typeChars(instance, sample)
      assert.deepEqual(instance.getJSON().content?.[0], paragraph({ type: 'text', text: sample }), sample)
      instance.destroy()
    }
  })

  it('toggles strikethrough on highlighted text when pressing Shift + ~, keeping the selection', () => {
    const instance = editor(paragraph({ type: 'text', text: 'say hello world' }))
    instance.commands.setTextSelection({ from: 5, to: 10 })

    assert.equal(pressKey(instance, SHIFT_TILDE), true)
    assert.deepEqual(
      instance.getJSON().content?.[0],
      paragraph({ type: 'text', text: 'say ' }, text('hello', 'strike'), { type: 'text', text: ' world' }),
    )
    assert.equal(instance.state.selection.from, 5)
    assert.equal(instance.state.selection.to, 10)

    // Pressing Shift + ~ again removes strikethrough, just like Cmd + B.
    assert.equal(pressKey(instance, SHIFT_TILDE), true)
    assert.deepEqual(instance.getJSON().content?.[0], paragraph({ type: 'text', text: 'say hello world' }))
    assert.equal(instance.state.selection.from, 5)
    assert.equal(instance.state.selection.to, 10)
    instance.destroy()
  })

  it('lets Shift + ~ type a literal ~ when nothing is highlighted', () => {
    const instance = editor(paragraph({ type: 'text', text: 'hello' }))
    assert.equal(pressKey(instance, SHIFT_TILDE), false)
    instance.destroy()
  })

  it('does not intercept Shift + ~ in a page title or code block', () => {
    const instance = headlessEditor(
      {
        type: 'doc',
        content: [
          { type: 'title', content: [{ type: 'text', text: 'Notes' }] },
          { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] },
        ],
      },
      1,
    )

    // Selection in title (marks disallowed)
    instance.commands.command(({ tr }) => {
      tr.setSelection(TextSelection.create(tr.doc, 1, 6))
      return true
    })
    assert.equal(pressKey(instance, SHIFT_TILDE), false)

    // Selection in codeBlock (marks disallowed)
    let codeStart = 0
    instance.state.doc.descendants((node, pos) => {
      if (node.type.name === 'codeBlock') codeStart = pos + 1
    })
    instance.commands.command(({ tr }) => {
      tr.setSelection(TextSelection.create(tr.doc, codeStart, codeStart + 5))
      return true
    })
    assert.equal(pressKey(instance, SHIFT_TILDE), false)
    instance.destroy()
  })

  it('does not intercept Shift + ~ when the editor is read-only', () => {
    const instance = editor(paragraph({ type: 'text', text: 'hello' }))
    instance.setEditable(false, false)
    instance.commands.setTextSelection({ from: 1, to: 6 })
    assert.equal(pressKey(instance, SHIFT_TILDE), false)
    assert.deepEqual(instance.getJSON().content?.[0], paragraph({ type: 'text', text: 'hello' }))
    instance.destroy()
  })
})
