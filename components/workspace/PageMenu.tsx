'use client'

import { createContext, useContext, useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import { Icon } from '@/components/ui/Icon'
import { MenuItem, MenuSeparator, Popover } from '@/components/ui/Popover'
import { setPageLocked, toggleFavorite, trashPage } from '@/lib/db/pages'
import type { PageRow } from '@/lib/db/schema'

type InitialFocus = 'first' | 'last' | null

export interface PageMenuActions {
  exportingPageId: string | null
  onAddSubpage: (parentId: string) => void
  onExport: (pageId: string) => void
  onRequestUnlock: (page: PageRow) => void
}

/** Shared note actions provided by the workspace so the header, sidebar and
 *  subpage-list menus all offer the same commands without prop-drilling. */
export const PageMenuContext = createContext<PageMenuActions | null>(null)

/** Actions for a note, tucked into a single three-dot menu. Used in the note
 *  header as well as on note rows in the sidebar and subpage lists. */
export function PageMenu({
  page,
  variant = 'header',
  exporting,
  onAddSubpage,
  onExport,
  onRequestUnlock,
}: {
  page: PageRow
  variant?: 'header' | 'row'
  exporting?: boolean
  onAddSubpage?: () => void
  onExport?: (pageId: string) => void
  onRequestUnlock?: (page: PageRow) => void
}) {
  const actions = useContext(PageMenuContext)
  const handleAddSubpage = onAddSubpage ?? (actions ? () => actions.onAddSubpage(page.id) : undefined)
  const handleExport = onExport ?? actions?.onExport
  const handleRequestUnlock = onRequestUnlock ?? actions?.onRequestUnlock
  const exportingThis = exporting ?? actions?.exportingPageId === page.id
  const exportingAny = exporting ?? (actions ? actions.exportingPageId !== null : false)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const initialFocusRef = useRef<InitialFocus>(null)
  const restoreFocus = () => triggerRef.current?.focus({ preventScroll: true })
  const isRow = variant === 'row'
  const label = isRow ? `Actions for ${page.title || 'Untitled'}` : 'Note actions'

  const focusItem = (which: 'first' | 'last') => {
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
    if (buttons.length === 0) return
    const target = which === 'last' ? buttons[buttons.length - 1] : buttons[0]
    target?.focus({ preventScroll: true })
  }

  return (
    <Popover
      align="end"
      width="auto"
      label={label}
      className="min-w-[200px] pointer-coarse:min-w-[230px] pointer-coarse:text-[15.5px]"
      trigger={({ open, toggle, ref }) => (
        <button
          type="button"
          ref={(node) => {
            ref(node)
            triggerRef.current = node
          }}
          data-open={open || undefined}
          data-busy={exportingThis || undefined}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          title={exportingThis ? 'Exporting…' : 'Note actions'}
          onPointerDown={() => {
            initialFocusRef.current = null
          }}
          onClick={(event) => {
            event.stopPropagation()
            toggle()
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const which = event.key === 'ArrowUp' ? 'last' : 'first'
              if (open) {
                focusItem(which)
              } else {
                initialFocusRef.current = which
                toggle()
              }
            } else if (event.key === 'Tab' && open) {
              if (event.shiftKey) {
                toggle()
              } else {
                event.preventDefault()
                focusItem('first')
              }
            } else if ((event.key === 'Enter' || event.key === ' ') && !open) {
              initialFocusRef.current = 'first'
            }
          }}
          className={
            isRow
              ? `grid size-6 shrink-0 touch-manipulation place-items-center rounded-md transition-colors hover:bg-[var(--active)] hover:text-muted active:bg-[var(--active)] pointer-coarse:text-muted ${
                  open ? 'bg-[var(--active)] text-muted' : 'text-faint'
                }`
              : `pointer-events-auto ml-auto grid size-8 shrink-0 place-items-center rounded-md shadow-[var(--shadow-subtle)] transition-colors hover:bg-[var(--hover)] hover:text-muted pointer-coarse:text-muted ${
                  open ? 'bg-[var(--hover)] text-muted' : 'bg-sunken text-faint'
                }`
          }
        >
          <Icon
            name={exportingThis ? 'refresh' : 'more'}
            size={isRow ? 16 : 18}
            strokeWidth={exportingThis ? 1.8 : isRow ? 3.6 : 3.2}
            className={exportingThis ? 'animate-spin' : ''}
          />
        </button>
      )}
    >
      {(close) => (
        <PageMenuItems
          page={page}
          exportingThis={exportingThis}
          exportingAny={exportingAny}
          onAddSubpage={handleAddSubpage}
          onExport={handleExport}
          onRequestUnlock={handleRequestUnlock}
          close={close}
          restoreFocus={restoreFocus}
          triggerRef={triggerRef}
          listRef={listRef}
          initialFocusRef={initialFocusRef}
        />
      )}
    </Popover>
  )
}

function PageMenuItems({
  page,
  exportingThis,
  exportingAny,
  onAddSubpage,
  onExport,
  onRequestUnlock,
  close,
  restoreFocus,
  triggerRef,
  listRef,
  initialFocusRef,
}: {
  page: PageRow
  exportingThis: boolean
  exportingAny: boolean
  onAddSubpage?: () => void
  onExport?: (pageId: string) => void
  onRequestUnlock?: (page: PageRow) => void
  close: () => void
  restoreFocus: () => void
  triggerRef: RefObject<HTMLButtonElement | null>
  listRef: RefObject<HTMLDivElement | null>
  initialFocusRef: RefObject<InitialFocus>
}) {
  const locked = page.isLocked === 1
  useEffect(() => {
    const which = initialFocusRef.current
    initialFocusRef.current = null
    if (!which) return
    const frame = requestAnimationFrame(() => {
      const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
      const target = which === 'last' ? buttons[buttons.length - 1] : buttons[0]
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [initialFocusRef, listRef])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    if (buttons.length === 0) return
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let next = index
    if (event.key === 'ArrowDown') next = (index + 1) % buttons.length
    else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'Tab') {
      if (event.shiftKey) {
        event.preventDefault()
        if (index > 0) {
          buttons[index - 1]?.focus()
        } else {
          close()
          restoreFocus()
        }
      } else if (index >= 0 && index < buttons.length - 1) {
        event.preventDefault()
        buttons[index + 1]?.focus()
      } else {
        // Tabbing past the last item closes the menu and lets focus continue
        // after the trigger in the page's normal tab order.
        close()
        restoreFocus()
      }
      return
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      restoreFocus()
      return
    } else return
    event.preventDefault()
    buttons[next]?.focus()
  }

  return (
    <div
      ref={listRef}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null
        if (next && !event.currentTarget.contains(next) && !triggerRef.current?.contains(next)) close()
      }}
    >
      {onAddSubpage && (
        <MenuItem
          disabled={locked}
          icon={<Icon name="plus" size={16} strokeWidth={1.8} className="text-muted" />}
          onClick={() => {
            close()
            onAddSubpage()
          }}
        >
          Add a subpage
        </MenuItem>
      )}
      <MenuItem
        icon={
          <Icon
            name="star"
            size={16}
            strokeWidth={1.8}
            filled={page.isFavorite === 1}
            className={page.isFavorite === 1 ? 'text-star' : 'text-muted'}
          />
        }
        onClick={() => {
          close()
          void toggleFavorite(page.id)
        }}
      >
        {page.isFavorite ? 'Remove from favourites' : 'Add to favourites'}
      </MenuItem>
      <MenuItem
        icon={<Icon name={locked ? 'unlock' : 'lock'} size={16} strokeWidth={1.8} className="text-muted" />}
        onClick={() => {
          close()
          if (locked) onRequestUnlock?.(page)
          else void setPageLocked(page.id, true)
        }}
      >
        {locked ? 'Unlock note' : 'Lock note'}
      </MenuItem>
      {onExport && (
        <MenuItem
          disabled={exportingAny}
          icon={
            <Icon
              name={exportingThis ? 'refresh' : 'export'}
              size={16}
              strokeWidth={1.8}
              className={exportingThis ? 'animate-spin text-muted' : 'text-muted'}
            />
          }
          onClick={() => {
            close()
            onExport(page.id)
          }}
        >
          {exportingThis ? 'Exporting…' : 'Export as PDF'}
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem
        tone="danger"
        disabled={locked}
        icon={<Icon name="trash" size={16} strokeWidth={1.8} />}
        onClick={() => {
          close()
          void trashPage(page.id)
        }}
      >
        Move to trash
      </MenuItem>
    </div>
  )
}
