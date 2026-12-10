import { markInputRule, markPasteRule, type InputRuleFinder, type PasteRuleFinder } from '@tiptap/core'
import { Bold } from '@tiptap/extension-bold'
import { Code } from '@tiptap/extension-code'
import { Italic } from '@tiptap/extension-italic'
import { Strike } from '@tiptap/extension-strike'
import { Underline } from '@tiptap/extension-underline'
import { codeEdgePlugin, codeEdgeShortcuts } from './codeEdges'

const DOUBLE_TILDE_INPUT = /~~([^\s~](?:[^~]*[^\s~])?)~~$/
const SINGLE_TILDE_INPUT = /~([^\s~](?:[^~]*[^\s~])?)~$/
const DOUBLE_TILDE_PASTE = /~~([^\s~](?:[^~]*[^\s~])?)~~/
const SINGLE_TILDE_PASTE = /~([^\s~](?:[^~]*[^\s~])?)~/

/** Match `~text~` or `~~text~~` at the end of the text just typed, without
 *  leading/trailing spaces inside the tildes (so `~50 to ~100` stays plain)
 *  and without colliding with an extra adjacent tilde (so `~~text~` waits for
 *  the second closing `~` instead of firing the single-tilde rule early). */
function tildeInputMatch(pattern: RegExp): InputRuleFinder {
  return (text) => {
    const match = pattern.exec(text)
    if (!match) return null
    if (match.index > 0 && text[match.index - 1] === '~') return null
    return { index: match.index, text: match[0], replaceWith: match[1] }
  }
}

function tildePasteMatch(pattern: RegExp): PasteRuleFinder {
  return (text) => {
    const regex = new RegExp(pattern.source, 'g')
    const matches = []
    let match
    while ((match = regex.exec(text)) !== null) {
      if (match.index > 0 && text[match.index - 1] === '~') continue
      if (text[match.index + match[0].length] === '~') continue
      matches.push({ index: match.index, text: match[0], replaceWith: match[1] })
    }
    return matches
  }
}

/** Strikethrough supporting both `~text~` and `~~text~~` markdown syntax, plus
 *  toggling strikethrough when pressing `~` (`Shift + ~`) over a selection. */
const Strikethrough = Strike.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      '~': () => {
        if (!this.editor.isEditable || this.editor.state.selection.empty) return false
        return this.editor.commands.toggleStrike()
      },
    }
  },
  addInputRules() {
    return [
      markInputRule({ find: tildeInputMatch(DOUBLE_TILDE_INPUT), type: this.type }),
      markInputRule({ find: tildeInputMatch(SINGLE_TILDE_INPUT), type: this.type }),
    ]
  },
  addPasteRules() {
    return [
      markPasteRule({ find: tildePasteMatch(DOUBLE_TILDE_PASTE), type: this.type }),
      markPasteRule({ find: tildePasteMatch(SINGLE_TILDE_PASTE), type: this.type }),
    ]
  },
})

/** Inline code with a caret stop on both sides of each edge (see codeEdges).
 *  That replaces Tiptap's own way out of code at the end of a line, which was
 *  to type a space for you. */
const InlineCode = Code.extend({
  exitable: false,
  addKeyboardShortcuts() {
    return { ...this.parent?.(), ...codeEdgeShortcuts(this.editor, this.type) }
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), codeEdgePlugin(this.type)]
  },
})

/** Bold, italic, underline, strikethrough and inline code, as StarterKit has
 *  them — except that Enter leaves them behind.
 *
 *  Tiptap carries whatever you were typing in onto the new line, so a bold
 *  sentence runs on into a bold paragraph nobody asked for. A new line starts
 *  plain, the way a link already does; turning the style back on is one
 *  keystroke, and noticing it never switched off is a paragraph too late. */
export const FormattingMarks = [Bold, Italic, Underline, Strikethrough, InlineCode].map((mark) =>
  mark.extend({ keepOnSplit: false }),
)
