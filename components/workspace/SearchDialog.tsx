'use client'

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from '@/components/ui/Icon'
import { activeDatabase } from '@/lib/db/dexie'
import type { EditedTimes } from '@/lib/db/editedAt'
import type { PageRow } from '@/lib/db/schema'
import { searchWorkspace, type SearchTexts } from '@/lib/db/search'
import { observeSearchIndex } from '@/lib/db/searchText'
import { scrollIntoList } from '@/lib/util/scroll'
import { useNoteWorkspaces } from './NoteWorkspacesContext'
import { ancestors } from './pageTrail'

type SearchRow = {
  id: string
  label: string
  description?: string
  icon: IconName
} & (
  | { kind: 'page'; page: PageRow }
  | { kind: 'space'; spaceId: string }
)

const NO_TEXTS: SearchTexts = new Map()
const NO_TIMES: EditedTimes = new Map()
const MAX_RESULTS = 3

/** Mounted only while open: body text and edit times stay out of startup. */
export function SearchDialog({ pages, onOpen, onClose }: {
  pages: PageRow[]
  onOpen: (id: string) => void
  onClose: () => void
}) {
  const { active: spaces, selectedId, select } = useNoteWorkspaces()
  const [query, setQuery] = useState('')
  const searchQuery = query.trim()
  const showResults = searchQuery.length > 0
  const [index, setIndex] = useState(0)
  const [texts, setTexts] = useState(NO_TEXTS)
  const [edited, setEdited] = useState(NO_TIMES)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const running = useRef(false)
  const restoreFocus = useRef(true)
  const pointer = useRef({ x: -1, y: -1 })
  const id = useId()
  const byId = useMemo(() => new Map(pages.map((row) => [row.id, row])), [pages])

  useLayoutEffect(() => {
    const modal = dialog.current!
    const previousFocus = document.activeElement
    // On phones the keyboard shrinks the visual viewport while the layout
    // viewport (and often dvh) still reaches underneath it.
    const viewport = window.visualViewport
    const place = () => {
      modal.style.setProperty('--search-viewport-top', `${viewport?.offsetTop ?? 0}px`)
      modal.style.setProperty('--search-viewport-height', `${viewport?.height ?? window.innerHeight}px`)
    }
    place()
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    modal.showModal()
    input.current?.focus({ preventScroll: true })
    return () => {
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
      modal.close()
      if (restoreFocus.current && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  useEffect(() => {
    const db = activeDatabase()
    if (!db) return
    const subscription = observeSearchIndex(db).subscribe({
      next: ({ texts, edited }) => {
        setTexts(texts)
        setEdited(edited)
      },
      error: () => {}, // Titles and spaces remain searchable if the index cannot be read.
    })
    return () => subscription.unsubscribe()
  }, [])

  const hits = useMemo(
    () => searchWorkspace(pages, spaces, searchQuery, texts, edited, MAX_RESULTS),
    [pages, spaces, searchQuery, texts, edited],
  )
  const rows: SearchRow[] = hits.map((hit): SearchRow => {
    if (hit.kind === 'space') {
      const { space } = hit
      return {
        kind: 'space', id: `space:${space.id}`, spaceId: space.id,
        label: space.name, icon: 'panel',
        description: space.id === selectedId ? 'Current space' : 'Space',
      }
    }
    const { page: found, snippet } = hit
    const space = spaces.find((space) => space.id === found.workspaceId)?.name
    const path = [space, ...ancestors(byId, found).reverse().map((parent) => parent.title || 'Untitled')].filter(Boolean).join(' / ')
    return {
      kind: 'page', id: `page:${found.id}`, page: found,
      label: found.title || 'Untitled', icon: 'file',
      description: snippet ? `${path ? `${path} — ` : ''}${snippet}` : path,
    }
  })
  const selected = Math.min(index, rows.length - 1)
  const selectedRowId = rows[selected]?.id

  useEffect(() => {
    const container = list.current
    const option = container?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (container && option) scrollIntoList(container, option)
  }, [selectedRowId])

  const close = (returnFocus = true) => {
    restoreFocus.current = returnFocus
    // Release the modal before navigating so the next editor can take focus.
    dialog.current?.close()
    onClose()
  }

  const choose = async (row: SearchRow) => {
    if (running.current) return
    if (row.kind === 'page') {
      close(false)
      onOpen(row.page.id)
      return
    }

    running.current = true
    setBusy(true)
    setError('')
    try {
      await select(row.spaceId)
      close(false)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not switch spaces. Please try again.')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      data-search-dialog
      aria-label="Search notes and spaces"
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault()
        if (!running.current) close()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || running.current) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className="search-dialog pop-in fixed inset-x-0 bottom-auto mx-auto my-0 max-w-[560px] flex-col overflow-hidden rounded-xl border border-line bg-raised p-0 text-ink shadow-[var(--shadow-pop)] backdrop:bg-[var(--overlay)] open:flex"
    >
      <div className={`flex shrink-0 items-center gap-2.5 px-3 py-2.5${showResults || error ? ' border-b border-line' : ''}`}>
        <Icon name={busy ? 'refresh' : 'search'} size={19} className={`text-faint${busy ? ' animate-spin' : ''}`} />
        <input
          ref={input}
          role="combobox"
          aria-label="Search notes and spaces"
          aria-autocomplete="list"
          aria-expanded={showResults}
          aria-controls={showResults ? `${id}-results` : undefined}
          aria-activedescendant={selectedRowId ? `${id}-option-${selected}` : undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={busy}
          value={query}
          placeholder="Search notes and spaces"
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
            setError('')
          }}
          onKeyDown={(event) => {
            if (busy || event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Backspace' && query.length === 0) {
              event.preventDefault()
              close()
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setIndex(rows.length ? (selected + step + rows.length) % rows.length : 0)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (rows[selected]) void choose(rows[selected])
            }
          }}
          className="min-w-0 flex-1 bg-transparent py-1 text-[16px] outline-none placeholder:text-faint pointer-fine:text-[14.5px]"
        />
      </div>

      {error && <p role="alert" className="shrink-0 px-3.5 pt-3 text-danger">{error}</p>}
      {showResults && <div ref={list} id={`${id}-results`} role="listbox" aria-label="Notes and spaces" className="scrollbar-none relative min-h-0 overflow-y-auto overscroll-contain p-1.5">
        {rows.length === 0 && <p role="status" className="px-2 py-7 text-center text-[13.5px] text-faint pointer-coarse:text-[14.5px]">No notes or spaces match “{searchQuery}”.</p>}
        {rows.map((row, i) => (
          <div key={row.id} role="presentation">
            {i === 0 && (
              <p role="presentation" className="px-2.5 pb-1.5 pt-2 text-[11.5px] font-semibold uppercase tracking-wide text-faint pointer-coarse:text-[12.5px]">
                Notes and spaces
              </p>
            )}
            <button
              id={`${id}-option-${i}`}
              type="button"
              role="option"
              aria-selected={i === selected}
              aria-disabled={busy}
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={(event) => {
                const { clientX: x, clientY: y } = event
                if (x === pointer.current.x && y === pointer.current.y) return
                pointer.current = { x, y }
                if (!busy) setIndex(i)
              }}
              onClick={() => void choose(row)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors pointer-coarse:min-h-11 ${i === selected ? 'bg-[var(--active)]' : ''}`}
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-sunken text-muted">
                <Icon name={row.icon} size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{row.label}</span>
                {row.description && <span className="block truncate text-[11.5px] text-faint pointer-coarse:text-[12.5px]" title={row.description}>{row.description}</span>}
              </span>
              {row.kind === 'page' && row.page.isLocked === 1 && <Icon name="lock" size={13} className="text-faint" />}
              {row.kind === 'page' && row.page.isFavorite === 1 && <Icon name="star" size={13} filled className="text-star" />}
            </button>
          </div>
        ))}
      </div>}
    </dialog>,
    document.body,
  )
}
