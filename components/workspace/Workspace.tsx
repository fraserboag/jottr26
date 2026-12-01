'use client'

import dynamic from 'next/dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '@/components/ui/Icon'
import { LoadingScreen } from '@/components/ui/LoadingScreen'
import { Breadcrumb } from './Breadcrumb'
import { SearchDialog } from './SearchDialog'
import { EditorError } from './EditorError'
import { EmptyState } from './EmptyState'
import { EnsureFirstPage } from './EnsureFirstPage'
import { PagesContext } from './PagesContext'
import { NoteWorkspacesContext, useNoteWorkspaceState } from './NoteWorkspacesContext'
import { SettingsBar, SettingsPage } from './SettingsPage'
import { Sidebar } from './Sidebar'
import { StarButton } from './StarButton'
import { TrashBar, TrashPage } from './TrashPage'
import { useWorkspace } from './WorkspaceProvider'
import { usePageTrail, useEntryFromAbove } from './pageTrail'
import { useSidebarDrawer } from './useSidebarDrawer'
import { useSidebarResize } from './useSidebarResize'
import { useAllPages, useTrashedPages } from '@/lib/db/hooks'
import { createPage, trashPage } from '@/lib/db/pages'
import { useOpenPageId, useView, type View } from '@/lib/util/route'
import { afterPaint, idleAfterPaint } from '@/lib/util/idle'
import { listenForMouseHistory } from '@/lib/util/mouseHistory'
import { markStartup } from '@/lib/util/startupTiming'

// Kept out of hydration so the workspace can open before the editor is
// evaluated. Its build manifest lets the worker cache these chunks without
// loading or evaluating them in the foreground.
const loadEditor = () => {
  markStartup('editor-load-start')
  return import('@/components/editor/Editor')
}
const Editor = dynamic(() => {
  markStartup('editor-load-start')
  return import('@/components/editor/Editor').then((m) => m.Editor)
}, {
  ssr: false,
  loading: () => (
    <div className="appear-late flex items-center gap-1.5 text-muted">
      <Icon name="refresh" size={16} className="animate-spin" />
      <span>Loading the editor…</span>
    </div>
  ),
})

// The gap between the wide sidebar and the window's edges, on every side.
const SIDEBAR_INSET = 10

export function Workspace() {
  const { userId } = useWorkspace()
  const pages = useAllPages(userId)
  const [openId, open] = useOpenPageId()
  const [view, openView] = useView()
  const trashed = useTrashedPages(userId)
  const noteWorkspaces = useNoteWorkspaceState(pages ?? [])
  const activeIds = useMemo(() => new Set(noteWorkspaces.active.map((row) => row.id)), [noteWorkspaces.active])
  const activePages = useMemo(() => (pages ?? []).filter((page) => activeIds.has(page.workspaceId)), [pages, activeIds])
  const visiblePages = useMemo(() => activePages.filter((page) => page.workspaceId === noteWorkspaces.selectedId), [activePages, noteWorkspaces.selectedId])
  const visibleTrash = useMemo(() => {
    const deletedIds = new Set(noteWorkspaces.workspaces.filter((row) => row.deletedAt).map((row) => row.id))
    return (trashed ?? []).filter((page) => deletedIds.has(page.workspaceId) || (activeIds.has(page.workspaceId) && page.workspaceId === noteWorkspaces.selectedId))
  }, [trashed, activeIds, noteWorkspaces.workspaces, noteWorkspaces.selectedId])
  const { wide, sidebarOpen, setSidebarOpen, afterDrawerShuts } = useSidebarDrawer()
  const { width, dragging, startResize, endResize } = useSidebarResize()
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchShortcut] = useState(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘K' : 'Ctrl K')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<{ pageId: string; message: string } | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.shiftKey) return
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      // Leave confirmations and other modal work in control of their keys.
      if (document.querySelector('dialog[open]:not([data-search-dialog]), [role="alertdialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (document.querySelector('[data-search-dialog][aria-busy="true"]')) return
      setSearchOpen((open) => !open)
    }
    // Capture also works while typing in the editor or another search field.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  useEffect(() => listenForMouseHistory(window), [])

  const pagesReady = pages !== undefined && noteWorkspaces.ready

  useEffect(() => {
    if (!pagesReady) return
    markStartup('pages-ready')
    return afterPaint(() => markStartup('workspace-painted'))
  }, [pagesReady])

  // Let the page list paint before importing and evaluating optional editor
  // code. Selecting a note cancels this warmup; dynamic() loads it immediately.
  // Offline safety still comes from the worker's build manifest.
  useEffect(() => {
    if (!pagesReady || openId || view) return
    return idleAfterPaint(() => {
      if (navigator.onLine && document.visibilityState === 'visible') {
        loadEditor().catch(() => undefined)
      }
    })
  }, [pagesReady, openId, view])

  // The welcome page needs the same clear view as a page picked from the list.
  const landOn = useCallback(
    (id: string) => afterDrawerShuts(() => open(id, { replace: true })),
    [open, afterDrawerShuts],
  )

  const byId = useMemo(() => new Map(activePages.map((page) => [page.id, page])), [activePages])
  const page = openId ? (byId.get(openId) ?? null) : null
  // An empty trash gets the empty state rather than a title over nothing. It
  // waits for the query, so a full trash never flashes as an empty one.
  const trashEmpty = !page && view === 'trash' && trashed !== undefined && visibleTrash.length === 0

  useEffect(() => {
    if (!pagesReady || !openId) return
    const removed = trashed?.some((row) => row.id === openId) || (pages?.some((row) => row.id === openId && !activeIds.has(row.workspaceId)))
    if (removed) open(null, { replace: true, workspaceId: noteWorkspaces.selectedId })
  }, [pagesReady, openId, trashed, pages, activeIds, noteWorkspaces.selectedId, open])

  const trail = usePageTrail(byId, page)
  const enteringFromAbove = useEntryFromAbove(byId, openId)

  const openPage = useCallback(
    (id: string | null) => {
      // Opening a page on a narrow screen gets the drawer out of the way.
      // Closing one leaves it up: the list is what you came back to.
      if (id) afterDrawerShuts(() => open(id))
      else open(id)
    },
    [open, afterDrawerShuts],
  )

  useEffect(() => {
    if (!page) return
    const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.shiftKey || event.key !== 'ArrowUp') return
      const modifier = apple
        ? event.metaKey && !event.ctrlKey && !event.altKey
        : event.altKey && !event.ctrlKey && !event.metaKey
      if (!modifier || document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      const parent = page.parentId ? byId.get(page.parentId) : undefined
      openPage(parent?.id ?? null)
      if (!parent) setSidebarOpen(true)
    }
    // Capture keeps navigation available while typing in the note.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [page, byId, openPage, setSidebarOpen])

  const showView = useCallback(
    (next: View) => afterDrawerShuts(() => openView(next)),
    [openView, afterDrawerShuts],
  )

  const exportCurrentPage = useCallback(async (pageId: string) => {
    if (exporting) return
    setExporting(true)
    setExportError(null)
    try {
      let exportMod: typeof import('@/lib/export')
      try {
        exportMod = await import('@/lib/export')
      } catch (loadError) {
        if (!navigator.onLine) {
          throw new Error('Export needs a connection once after an update, then works offline.')
        }
        throw loadError
      }
      await exportMod.exportPageAsZip(pageId)
    } catch (error) {
      setExportError({
        pageId,
        message: error instanceof Error ? error.message : 'Could not export this page.',
      })
    } finally {
      setExporting(false)
    }
  }, [exporting])

  if (!pages || !noteWorkspaces.ready) return <LoadingScreen label="Opening your notes…" />

  return (
    <NoteWorkspacesContext.Provider value={noteWorkspaces}>
    <PagesContext.Provider value={visiblePages}>
      <div
        className={`flex h-dvh overflow-hidden bg-surface${
          dragging ? ' cursor-col-resize select-none [&_button]:cursor-col-resize' : ''
        }`}
      >
        <EnsureFirstPage pages={pages} onCreated={landOn} />

        {/* Kept in the page while shut, so it fades with the drawer's slide both
            ways rather than blinking on and off around it. */}
        {!wide && (
          <div
            className={`fixed inset-0 z-40 bg-[var(--overlay)] transition-opacity duration-200 ${
              sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
            onPointerDown={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        <aside
          className={`${
            wide
              ? `relative shrink-0 ${dragging ? '' : 'transition-[width] duration-200'}`
              : // The shadow fades out with the slide: its blur reaches far enough
                // past the drawer's edge to stay visible on the page once the
                // drawer itself is off screen. The slide is named as `translate`
                // rather than `transform` because that is the property the
                // translate utilities set — transitioning `transform` leaves the
                // drawer snapping open with no animation at all.
                `fixed inset-y-0 left-0 z-40 w-[min(300px,86vw)] transition-[translate,box-shadow] duration-200 ${sidebarOpen ? 'translate-x-0 shadow-[var(--shadow-pop)]' : '-translate-x-full shadow-none'}`
          } overflow-hidden`}
          style={wide ? { width: sidebarOpen ? width + SIDEBAR_INSET * 2 : 0 } : undefined}
          aria-label="Pages"
          aria-hidden={!sidebarOpen}
          inert={!sidebarOpen}
        >
          {/* On a wide screen the sidebar floats a few pixels in from the
              window's edges, rounded like the app's other panels. The inset is
              added around the kept width rather than taken out of it. */}
          <div
            className={wide ? 'h-full' : 'h-full w-full'}
            style={wide ? { width: width + SIDEBAR_INSET * 2, padding: SIDEBAR_INSET } : undefined}
          >
            <div className={wide ? 'h-full overflow-hidden rounded-xl shadow-[var(--shadow-subtle)]' : 'h-full'}>
              <Sidebar
                pages={visiblePages}
                openId={openId}
                onOpen={openPage}
                view={view}
                onOpenView={showView}
                onOpenSearch={() => setSearchOpen(true)}
                searchShortcut={searchShortcut}
              />
            </div>
          </div>
        </aside>

        {/* Outside the sidebar on purpose. Inside it, the six pixels of grab area
            would sit on top of the page list's own scrollbar, which is nine
            pixels wide, and anyone whose scrollbars are always visible could not
            reach the thumb. Out here it fills the gap beside the sidebar and
            hangs a little over the page's left margin, its line drawn down the
            middle of the gap. */}
        {wide && sidebarOpen && (
          <div className="relative z-40 w-0 shrink-0">
            <div
              className="group absolute inset-y-0 cursor-col-resize touch-none"
              style={{ left: -SIDEBAR_INSET, width: SIDEBAR_INSET + 3 }}
              onPointerDown={startResize}
              onLostPointerCapture={() => endResize()}
            >
              <div
                className={`absolute w-0.5 bg-accent transition-opacity ${
                  dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                }`}
                style={{ top: SIDEBAR_INSET, bottom: SIDEBAR_INSET, left: SIDEBAR_INSET / 2 - 1 }}
              />
            </div>
          </div>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col">
          {/* The top left: the way back to a hidden sidebar. It floats over
              the page rather than scrolling away with it. The row itself lets
              clicks through to the page; only what is drawn in it takes them. */}
          <div className="float-top pointer-events-none absolute left-2 right-12 z-30 flex min-w-0 items-center gap-2">
            {/* The same pale box and shadow as the note controls, so the page's left
                edge can pass underneath on a phone without the icon looking
                like part of the text. */}
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Show sidebar"
                className="pointer-events-auto grid rounded-md bg-sunken shadow-[var(--shadow-subtle)] size-8 shrink-0 place-items-center text-faint transition-colors hover:bg-[var(--hover)] hover:text-muted pointer-coarse:text-muted"
              >
                <Icon name="panel" size={18} />
              </button>
            )}
          </div>

          {(page || view) && !trashEmpty ? (
            <div className="scrollbar-none relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
              {/* The trail and note controls are part of the page: they start level
                  with the sidebar button, the trail just past it, but scroll
                  away with the text rather than floating over it, so they need
                  no backdrop. The controls share a pale box, and on a wide
                  screen that box sits as far in from the edge as the trail's text.
                  On a wide screen the trail only steps aside while the button is
                  there. */}
              {page && (
                <div
                  className={`float-top pointer-events-none absolute left-2 z-10 flex min-w-0 items-center gap-2 ${wide ? 'right-4' : 'right-2'} ${
                    wide && sidebarOpen ? 'pl-2' : 'pl-10'
                  }`}
                >
                  {trail.length > 1 && <Breadcrumb trail={trail} onOpen={openPage} truncate={wide} />}
                  {wide && (
                    <div className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1 rounded-md bg-sunken shadow-[var(--shadow-subtle)]">
                      <button
                        type="button"
                        aria-label="Add a subpage"
                        title="Add a subpage"
                        onClick={() => void createPage({ parentId: page.id }).then(openPage)}
                        className="grid size-8 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-[var(--hover)] hover:text-muted pointer-coarse:text-muted"
                      >
                        <Icon name="plus" size={18} strokeWidth={1.8} />
                      </button>
                      <StarButton page={page} className="rounded-md" />
                      <button
                        type="button"
                        disabled={exporting}
                        aria-label={`Export ${page.title || 'Untitled'} as PDF`}
                        title={exporting ? 'Exporting…' : 'Export as PDF'}
                        onClick={() => void exportCurrentPage(page.id)}
                        className="grid size-8 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-[var(--hover)] hover:text-muted disabled:opacity-50 pointer-coarse:text-muted"
                      >
                        <Icon name={exporting ? 'refresh' : 'export'} size={18} strokeWidth={1.8} className={exporting ? 'animate-spin' : ''} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${page.title || 'Untitled'} to trash`}
                        title="Move to trash"
                        onClick={() => void trashPage(page.id)}
                        className="grid size-8 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-[var(--hover)] hover:text-danger pointer-coarse:text-muted"
                      >
                        <Icon name="trash" size={18} strokeWidth={1.8} />
                      </button>
                    </div>
                  )}
                </div>
              )}
              {page && wide && exportError?.pageId === page.id && (
                <div
                  role="alert"
                  className="pop-in fixed right-4 top-14 z-30 flex max-w-sm items-center gap-2 rounded-lg border border-line bg-raised px-3 py-2 text-[13px] text-danger shadow-[var(--shadow-subtle)]"
                >
                  <span className="min-w-0 flex-1">{exportError.message}</span>
                  <button
                    type="button"
                    aria-label="Dismiss export error"
                    onClick={() => setExportError(null)}
                    className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-[var(--hover)] hover:text-muted"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              )}
              {/* The trash takes the same row: its count where the trail would
                  be, and the button to empty it where the note controls would be. */}
              {!page && view === 'trash' && (
                <div
                  className={`float-top pointer-events-none absolute left-2 z-10 flex min-w-0 items-center gap-2 ${wide ? 'right-4' : 'right-2'} ${
                    wide && sidebarOpen ? 'pl-2' : 'pl-10'
                  }`}
                >
                  <TrashBar pages={visibleTrash} />
                </div>
              )}
              {/* And the settings put the version there. */}
              {!page && view === 'settings' && (
                <div
                  className={`float-top pointer-events-none absolute left-2 z-10 flex min-w-0 items-center gap-2 ${wide ? 'right-4' : 'right-2'} ${
                    wide && sidebarOpen ? 'pl-2' : 'pl-10'
                  }`}
                >
                  <SettingsBar />
                </div>
              )}
              {/* 700px of text, the same column Notion sets, plus the side padding:
                  the cap is the two added together, not the column on its own. */}
              {/* Narrow screens centre nothing, so the floating button would sit on
                  the first line of the page. The extra padding drops it clear, and
                  follows the notch the button is offset by. It does not depend on
                  the sidebar being hidden: there the sidebar is a drawer over the
                  page, and keying on it would shuffle the page up and down as the
                  drawer opened and closed. */}
              {/* Keyed on the page so the slide replays on every navigation. The
                  editor underneath already remounts per page, so this costs
                  nothing more than it did. The trash and the settings take the same
                  column. */}
              <div
                key={page?.id ?? view}
                className={`page-enter mx-auto w-full max-w-[780px] has-[[data-editor-error]]:flex has-[[data-editor-error]]:min-h-full has-[[data-editor-error]]:flex-col has-[[data-editor-error]]:py-0 px-5 pb-[calc(4rem+var(--toolbar-inset,0px))] sm:px-10 ${enteringFromAbove ? '[--enter-side:-1] ' : ''}${
                  wide
                    ? 'pt-28'
                    : 'pt-[calc(max(0.5rem,env(safe-area-inset-top))+4.5rem)] pointer-coarse:pt-[calc(max(0.5rem,env(safe-area-inset-top))+5rem)]'
                }`}
              >
                {page ? (
                  <EditorError>
                    <Editor pageId={page.id} />
                  </EditorError>
                ) : view === 'settings' ? (
                  <SettingsPage />
                ) : (
                  <TrashPage pages={visibleTrash} />
                )}
              </div>
            </div>
          ) : trashEmpty ? (
            <EmptyState icon="trash" label="Trash is empty" />
          ) : (
            <EmptyState />
          )}
        </main>
        {searchOpen && (
          <SearchDialog
            pages={activePages}
            onOpen={openPage}
            onClose={() => setSearchOpen(false)}
          />
        )}
      </div>
    </PagesContext.Provider>
    </NoteWorkspacesContext.Provider>
  )
}
