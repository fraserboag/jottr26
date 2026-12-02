import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getExtensionField, type KeyboardShortcutCommand } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { headlessEditor } from './editor'
import { isPlainEscape, matchSidebarShortcut, sidebarShortcutLabels, type ShortcutKeyEvent } from '../lib/util/shortcuts'

const TIPTAP_OWN = new Set(['keymap', 'listKeymap'])

function keyEvent(overrides: Partial<ShortcutKeyEvent>): ShortcutKeyEvent {
  return {
    defaultPrevented: false,
    isComposing: false,
    keyCode: 0,
    repeat: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    key: '',
    code: '',
    ...overrides,
  }
}

describe('keyboard shortcuts', () => {
  it('dispatch nothing for a key none of them takes', () => {
    const title = { type: 'title', content: [{ type: 'text', text: 'N' }] }
    const line = { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }
    // Mid-word, where every Backspace binding in the page's extensions declines.
    const instance = headlessEditor({ type: 'doc', content: [title, line] }, 6)
    let dispatched = 0
    instance.on('transaction', () => {
      dispatched += 1
    })

    let bindings = 0
    for (const extension of instance.extensionManager.extensions) {
      if (extension.type === 'mark') continue
      const shortcuts = getExtensionField<() => Record<string, KeyboardShortcutCommand>>(
        extension,
        'addKeyboardShortcuts',
        {
          name: extension.name,
          options: extension.options,
          storage: extension.storage,
          editor: instance,
          type: instance.schema.nodes[extension.name],
        },
      )
      const backspace = shortcuts?.().Backspace
      // Tiptap's own keymaps run through its command chain, which dispatches
      // whatever they return. Only this app's bindings are in question here.
      if (!backspace || TIPTAP_OWN.has(extension.name)) continue
      assert.equal(backspace({ editor: instance }), false, extension.name)
      bindings += 1
    }

    assert.ok(bindings > 3, 'several extensions bind Backspace')
    assert.equal(dispatched, 0)
  })

  it('take Backspace from the top of the body to the end of the title with Shift held, as iOS holds it there', () => {
    const title = { type: 'title', content: [{ type: 'text', text: 'Notes' }] }
    const line = { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }
    const instance = headlessEditor({ type: 'doc', content: [title, line] }, 8)
    const event = { key: 'Backspace', keyCode: 8, shiftKey: true, altKey: false, ctrlKey: false, metaKey: false }

    // The key goes to each plugin in turn, in the order the view would hand
    // it out, until one takes it. A headless editor only has them listed.
    const view = { state: instance.state, dispatch: instance.view.dispatch }
    const handled = instance.extensionManager.plugins.some((plugin) =>
      plugin.props.handleKeyDown?.call(plugin, view as never, event as KeyboardEvent),
    )

    assert.ok(handled)
    const { selection } = instance.state
    assert.ok(selection instanceof TextSelection && selection.empty, 'a caret, not the title selected whole')
    assert.equal(selection.head, 6)
  })
})

describe('sidebar shortcuts', () => {
  it('formats platform labels for New page, Search, Settings, and Trash', () => {
    assert.deepEqual(sidebarShortcutLabels('MacIntel'), {
      newPage: '⌘⇧E',
      search: '⌘⇧K',
      settings: '⌘⇧,',
      trash: '⌘⇧.',
    })
    assert.deepEqual(sidebarShortcutLabels('Win32'), {
      newPage: 'Ctrl Shift E',
      search: 'Ctrl Shift K',
      settings: 'Ctrl Shift ,',
      trash: 'Ctrl Shift .',
    })
  })

  it('matches New page, Search, Settings, and Trash shortcuts without catching unrelated keys', () => {
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: 'e', code: 'KeyE' })), 'newPage')
    assert.equal(matchSidebarShortcut(keyEvent({ ctrlKey: true, shiftKey: true, key: 'E', code: 'KeyE' })), 'newPage')
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, key: 'e', code: 'KeyE' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ shiftKey: true, key: 'E', code: 'KeyE' })), null)

    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: 'k', code: 'KeyK' })), 'search')
    assert.equal(matchSidebarShortcut(keyEvent({ ctrlKey: true, shiftKey: true, key: 'K', code: 'KeyK' })), 'search')
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, key: 'k', code: 'KeyK' })), null)

    // US/UK QWERTY shifted comma/period produce < and >
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: '<', code: 'Comma' })), 'settings')
    assert.equal(matchSidebarShortcut(keyEvent({ ctrlKey: true, shiftKey: true, key: ',', code: 'Comma' })), 'settings')
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: '>', code: 'Period' })), 'trash')
    assert.equal(matchSidebarShortcut(keyEvent({ ctrlKey: true, shiftKey: true, key: '.', code: 'Period' })), 'trash')

    // Non-US layouts (e.g. QWERTZ where Shift+, is ; and Shift+. is :)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: ';', code: 'Comma' })), 'settings')
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: ':', code: 'Period' })), 'trash')

    // Dvorak: Comma/Period physical keys are W/V — must not steal Cmd+Shift+W
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: 'W', code: 'Comma' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: 'V', code: 'Period' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: '<', code: 'KeyW' })), 'settings')
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, key: '>', code: 'KeyE' })), 'trash')

    // Plain Cmd+, and Cmd+. stay untouched (browser Settings / Safari Stop)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, key: ',', code: 'Comma' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, key: '.', code: 'Period' })), null)

    // Ignored states
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, altKey: true, key: '<', code: 'Comma' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, repeat: true, key: '<', code: 'Comma' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, defaultPrevented: true, key: '<', code: 'Comma' })), null)
    assert.equal(matchSidebarShortcut(keyEvent({ metaKey: true, shiftKey: true, isComposing: true, key: '<', code: 'Comma' })), null)
  })

  it('matches only an unmodified, unhandled Escape key', () => {
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', code: 'Escape' })), true)
    assert.equal(isPlainEscape(keyEvent({ key: 'Enter', code: 'Enter' })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', defaultPrevented: true })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', defaultPrevented: true }), { allowDefaultPrevented: true }), true)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', isComposing: true }), { allowDefaultPrevented: true }), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', keyCode: 229 }), { allowDefaultPrevented: true }), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', repeat: true })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', shiftKey: true })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', metaKey: true })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', ctrlKey: true })), false)
    assert.equal(isPlainEscape(keyEvent({ key: 'Escape', altKey: true })), false)
  })
})
