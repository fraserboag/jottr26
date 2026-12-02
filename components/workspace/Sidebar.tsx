'use client'

import { useMemo, useState } from 'react'
import { Icon, type IconName } from '@/components/ui/Icon'
import { createPageDropStore, PageDragContext, PageTree } from './PageTree'
import { buildTree, useDrawnRows, type TreeNode } from '@/lib/db/hooks'
import { createPage, movePageToWorkspace } from '@/lib/db/pages'
import {
  toggleExpanded,
  toggleExpandedFavourite,
  useExpanded,
  useExpandedFavourites,
} from '@/lib/util/expanded'
import { raiseKeyboard } from '@/lib/util/keyboard'
import { SIDEBAR_ARIA_SHORTCUTS, type ShortcutLabels } from '@/lib/util/shortcuts'
import { useNoteWorkspaces } from './NoteWorkspacesContext'
import { SpaceSwitcher } from './SpaceSwitcher'
import type { View } from '@/lib/util/route'
import type { PageRow } from '@/lib/db/schema'

export function Sidebar({
  pages,
  openId,
  onOpen,
  view,
  onOpenView,
  onOpenSearch,
  shortcuts,
  floating = false,
}: {
  pages: PageRow[]
  openId: string | null
  onOpen: (id: string | null) => void
  view: View | null
  onOpenView: (view: View) => void
  onOpenSearch: () => void
  shortcuts: ShortcutLabels
  floating?: boolean
}) {
  const { active, selectedId, select } = useNoteWorkspaces()
  const [error, setError] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  const [pageDrop, setPageDrop] = useState<string | null>(null)
  const [pageDropStore] = useState(createPageDropStore)
  const pageDrag = useMemo(() => ({
    dragId,
    setDragId: (id: string | null) => {
      setDragId(id)
      setPageDrop(null)
      pageDropStore.set(null)
    },
    drop: pageDropStore,
    clearWorkspaceDrop: () => setPageDrop(null),
  }), [dragId, pageDropStore])
  const selected = active.find((row) => row.id === selectedId)
  const showSpaceBar = active.length > 1
  const expanded = useExpanded()
  const expandedFavourites = useExpandedFavourites()

  // Sync rewrites rows' bookkeeping, which the sidebar doesn't draw; kept rows
  // mean the tree isn't rebuilt or redrawn for it.
  const rows = useDrawnRows(pages)
  const tree: TreeNode[] = useMemo(() => buildTree(rows), [rows])
  // Each favourite with its subpages, taken from the tree so they read the
  // same in both sections.
  const favourites: TreeNode[] = useMemo(() => {
    const nodes = new Map<string, TreeNode>()
    const walk = (list: TreeNode[]) => {
      for (const node of list) {
        nodes.set(node.page.id, node)
        walk(node.children)
      }
    }
    walk(tree)
    return rows.filter((page) => page.isFavorite).map((page) => nodes.get(page.id)!)
  }, [rows, tree])

  const panelClass = floating
    ? 'overflow-hidden rounded-xl bg-sidebar shadow-[var(--shadow-subtle)]'
    : ''

  return (
    <PageDragContext.Provider value={pageDrag}>
    <div className={`sidebar-tones relative flex h-full flex-col ${floating ? 'gap-2.5' : 'bg-sidebar'}`}>
      <div className={`flex min-h-0 flex-1 flex-col ${panelClass}`}>
        {showSpaceBar && (
          <div className="shrink-0 border-b border-line px-3 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2">
            <SpaceSwitcher
              spaces={active}
              selectedId={selectedId}
              onSelect={(id) => {
                setError('')
                void select(id).catch((error: Error) => setError(error.message))
              }}
              pageDropTargetId={dragId ? pageDrop : null}
              onTabDragOver={(spaceId, event) => {
                if (!dragId || spaceId === selectedId || !event.dataTransfer.types.includes('application/x-jottr-page')) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                pageDropStore.set(null)
                setPageDrop(spaceId)
              }}
              onTabDragLeave={(spaceId, event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null) && pageDrop === spaceId) {
                  setPageDrop(null)
                }
              }}
              onTabDrop={(spaceId, event) => {
                if (spaceId === selectedId) return
                const pageId = event.dataTransfer.getData('application/x-jottr-page')
                if (!pageId) return
                event.preventDefault()
                event.stopPropagation()
                void movePageToWorkspace(pageId, spaceId).catch((error: Error) => setError(error.message))
                setDragId(null)
                setPageDrop(null)
              }}
            />
          </div>
        )}
        {/* Clicking the empty space under the list closes the open page, the
            trash or the settings. Rows, and the menus they portal out of this
            element, bubble through here too, so only a click that landed on the
            space itself counts — and not one on the scrollbar, which Firefox
            reports as a click on the element it scrolls. */}
        <nav
          onClick={(event) => {
            if ((!openId && !view) || event.target !== event.currentTarget) return
            const bounds = event.currentTarget.getBoundingClientRect()
            if (event.clientX - bounds.left >= event.currentTarget.clientWidth) return
            onOpen(null)
          }}
          className={`scrollbar-none min-h-0 flex-1 overflow-y-auto px-3 pb-4 ${
            showSpaceBar ? 'pt-2.5' : 'pt-[max(0.5rem,env(safe-area-inset-top))]'
          }`}
        >
          {selected && (
            <section className="relative" aria-label={selected.name}>
              {!showSpaceBar && <SectionLabel>{selected.name}</SectionLabel>}
              <PageTree nodes={tree.filter((node) => node.page.workspaceId === selected.id)} openId={openId} onOpen={onOpen} expanded={expanded} onToggleExpand={toggleExpanded} onDropError={setError} />
              <AddPage
                shortcut={shortcuts.newPage}
                ariaKeyShortcuts={SIDEBAR_ARIA_SHORTCUTS.newPage}
                onClick={() => {
                  raiseKeyboard()
                  setError('')
                  void createPage({ workspaceId: selected.id }).then(onOpen).catch((error: Error) => setError(error.message))
                }}
              />
            </section>
          )}
          {error && <p role="alert" className="px-2 py-2 text-danger">{error}</p>}

          {favourites.length > 0 && (
            <div className="mt-3">
              <SectionLabel>Favourites</SectionLabel>
              <PageTree nodes={favourites} openId={openId} onOpen={onOpen} expanded={expandedFavourites} onToggleExpand={toggleExpandedFavourite} draggable={false} />
            </div>
          )}
        </nav>
      </div>

      <footer className={`flex shrink-0 flex-col px-3 pt-[13px] pb-[max(13px,env(safe-area-inset-bottom))] ${floating ? panelClass : 'border-t border-line'}`}>
        <SidebarAction
          icon="search"
          label="Search"
          current={false}
          onClick={onOpenSearch}
          shortcut={shortcuts.search}
          title={`Search notes and spaces (${shortcuts.search})`}
          ariaKeyShortcuts={SIDEBAR_ARIA_SHORTCUTS.search}
          hasPopup="dialog"
        />
        <SidebarAction
          icon="settings"
          label="Settings"
          current={view === 'settings'}
          onClick={() => onOpenView('settings')}
          shortcut={shortcuts.settings}
          title={`Settings (${shortcuts.settings})`}
          ariaKeyShortcuts={SIDEBAR_ARIA_SHORTCUTS.settings}
        />
        <SidebarAction
          icon="trash"
          label="Trash"
          current={view === 'trash'}
          onClick={() => onOpenView('trash')}
          shortcut={shortcuts.trash}
          title={`Trash (${shortcuts.trash})`}
          ariaKeyShortcuts={SIDEBAR_ARIA_SHORTCUTS.trash}
        />
      </footer>
    </div>
    </PageDragContext.Provider>
  )
}

function AddPage({
  onClick,
  shortcut,
  ariaKeyShortcuts,
}: {
  onClick: () => void
  shortcut: string
  ariaKeyShortcuts: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Add page (${shortcut})`}
      aria-keyshortcuts={ariaKeyShortcuts}
      // Lines up with the pages above it, the plus sitting where each page's
      // icon sits.
      className="my-px flex w-full items-center gap-1.5 rounded-md py-1 pl-1.5 pr-1 text-[14.5px] text-faint transition-colors hover:bg-[var(--hover)] hover:text-muted pointer-coarse:text-[16px]"
    >
      <span className="grid size-5 shrink-0 place-items-center">
        <Icon name="plus" size={15} strokeWidth={2} />
      </span>
      <span className="flex-1 text-left">Add page</span>
      <kbd className="pr-1 font-sans text-[11.5px] text-faint opacity-60 pointer-coarse:hidden" aria-hidden="true">{shortcut}</kbd>
    </button>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="cursor-default px-2 pb-1.5 pt-3 text-[11.5px] font-semibold uppercase tracking-wide text-faint pointer-coarse:text-[12.5px]">
      {children}
    </p>
  )
}

function SidebarAction({
  icon,
  label,
  current,
  onClick,
  shortcut,
  title,
  ariaKeyShortcuts,
  hasPopup,
}: {
  icon: IconName
  label: string
  current: boolean
  onClick: () => void
  shortcut?: string
  title?: string
  ariaKeyShortcuts?: string
  hasPopup?: 'dialog'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? 'page' : undefined}
      title={title}
      aria-keyshortcuts={ariaKeyShortcuts}
      aria-haspopup={hasPopup}
      // Spaced as the page rows above are, the icon in the same slot. The
      // footer is a column, so the margins add up to the rows' 2px gap.
      className={`my-px flex w-full items-center gap-1.5 rounded-md py-1 pl-1.5 pr-1 text-[14.5px] text-muted transition-colors pointer-coarse:text-[16px] ${
        current ? 'bg-[var(--selected)]' : 'hover:bg-[var(--hover)]'
      }`}
    >
      <span className="grid size-5 shrink-0 place-items-center">
        <Icon name={icon} size={15} className="text-muted" />
      </span>
      <span className="flex-1 text-left">{label}</span>
      {shortcut && <kbd className="pr-1 font-sans text-[11.5px] text-faint opacity-60 pointer-coarse:hidden" aria-hidden="true">{shortcut}</kbd>}
    </button>
  )
}
