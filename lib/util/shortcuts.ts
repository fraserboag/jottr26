export type SidebarShortcut = 'newPage' | 'search' | 'settings' | 'trash'

export type ShortcutLabels = Record<SidebarShortcut, string>

export const SIDEBAR_ARIA_SHORTCUTS: Record<SidebarShortcut, string> = {
  newPage: 'Meta+Shift+E Control+Shift+E',
  search: 'Meta+Shift+K Control+Shift+K',
  settings: 'Meta+Shift+, Control+Shift+,',
  trash: 'Meta+Shift+. Control+Shift+.',
}

export function isApplePlatform(platform: string) {
  return /Mac|iPhone|iPad|iPod/.test(platform)
}

export function sidebarShortcutLabels(platform: string): ShortcutLabels {
  const apple = isApplePlatform(platform)
  return {
    newPage: apple ? '⌘⇧E' : 'Ctrl Shift E',
    search: apple ? '⌘⇧K' : 'Ctrl Shift K',
    settings: apple ? '⌘⇧,' : 'Ctrl Shift ,',
    trash: apple ? '⌘⇧.' : 'Ctrl Shift .',
  }
}

export type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  'defaultPrevented' | 'isComposing' | 'keyCode' | 'repeat' | 'altKey' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'key' | 'code'
>

/** Match one of the workspace sidebar shortcuts (New page, Search, Settings, Trash).
 *
 *  All four share Mod+Shift: New page (E), Search (K), Settings (, —
 *  avoiding browser Settings on Cmd+,) and Trash (. — adjacent to Settings,
 *  avoiding Chrome's Cmd+Shift+Delete clear-browsing-data and Mod+Shift+T
 *  reopen-tab). */
export function matchSidebarShortcut(event: ShortcutKeyEvent): SidebarShortcut | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || !event.shiftKey) return null
  if (!(event.metaKey || event.ctrlKey)) return null

  const key = event.key.toLowerCase()
  if (key === 'e') return 'newPage'
  if (key === 'k') return 'search'
  if (event.key === ',' || event.key === '<' || (event.code === 'Comma' && !/^[a-z]$/i.test(event.key))) {
    return 'settings'
  }
  if (event.key === '.' || event.key === '>' || (event.code === 'Period' && !/^[a-z]$/i.test(event.key))) {
    return 'trash'
  }
  return null
}

/** True for an unmodified, unhandled Escape press (not cancelling an IME). */
export function isPlainEscape(
  event: ShortcutKeyEvent,
  { allowDefaultPrevented = false }: { allowDefaultPrevented?: boolean } = {},
): boolean {
  if ((!allowDefaultPrevented && event.defaultPrevented) || event.isComposing || event.keyCode === 229 || event.repeat) return false
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  return event.key === 'Escape'
}
