import { Extension } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { Plugin, PluginKey } from '@tiptap/pm/state'

/** Defense-in-depth read-only guard. While the editor is not editable (for
 *  example, on a locked note), reject any local transaction that would alter
 *  the document while still permitting remote Yjs collaboration updates. */
export const LockGuard = Extension.create({
  name: 'lockGuard',

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('lockGuard'),
        filterTransaction(transaction) {
          if (editor.isEditable || !transaction.docChanged) return true
          return isChangeOrigin(transaction)
        },
      }),
    ]
  },
})
