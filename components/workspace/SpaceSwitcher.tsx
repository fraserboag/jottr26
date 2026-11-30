'use client'

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { Icon } from '@/components/ui/Icon'
import { Popover } from '@/components/ui/Popover'

type Space = { id: string; name: string }

const TAB_GAP = 'gap-1'
const TAB_BASE = 'shrink-0 cursor-pointer whitespace-nowrap rounded-md px-2 py-1 text-[13px] font-medium leading-snug transition-colors pointer-coarse:px-2.5 pointer-coarse:py-1.5 pointer-coarse:text-[14.5px]'

export function SpaceSwitcher({
  spaces,
  selectedId,
  onSelect,
  pageDropTargetId = null,
  onTabDragOver,
  onTabDragLeave,
  onTabDrop,
}: {
  spaces: Space[]
  selectedId: string
  onSelect: (id: string) => void
  pageDropTargetId?: string | null
  onTabDragOver?: (spaceId: string, event: DragEvent<HTMLButtonElement>) => void
  onTabDragLeave?: (spaceId: string, event: DragEvent<HTMLButtonElement>) => void
  onTabDrop?: (spaceId: string, event: DragEvent<HTMLButtonElement>) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [collapsed, setCollapsed] = useState(false)

  const selectedName = spaces.find((space) => space.id === selectedId)?.name ?? ''

  // Measure the natural width of all horizontal tabs against the sidebar's
  // available width so the bar collapses to a dropdown whenever they would
  // overflow, and expands back as soon as there is room.
  useLayoutEffect(() => {
    const container = containerRef.current
    const measure = measureRef.current
    if (!container || !measure) return

    const update = () => {
      const available = container.clientWidth
      if (available <= 0) return
      const needed = Math.ceil(measure.getBoundingClientRect().width)
      setCollapsed(needed > available)
    }

    update()

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(container)
    observer.observe(measure)
    return () => observer.disconnect()
  }, [spaces])

  const onTabKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % spaces.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + spaces.length) % spaces.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = spaces.length - 1
    else return

    event.preventDefault()
    const target = spaces[next]
    if (!target) return
    tabRefs.current[next]?.focus()
    if (target.id !== selectedId) onSelect(target.id)
  }

  return (
    <div ref={containerRef} className="relative min-w-0">
      {/* Off-flow twin of the tab strip used solely to measure its natural
          width regardless of whether tabs or the dropdown are currently shown. */}
      <div aria-hidden="true" className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
        <div ref={measureRef} className={`inline-flex w-max items-center ${TAB_GAP}`}>
          {spaces.map((space) => (
            <span key={space.id} className={TAB_BASE}>
              {space.name}
            </span>
          ))}
        </div>
      </div>

      {collapsed ? (
        <Popover
          label="Choose space"
          className="pointer-coarse:text-[16px]"
          trigger={({ open, toggle, ref }) => (
            <button
              type="button"
              ref={(node) => { ref(node); triggerRef.current = node }}
              aria-label={`Choose space: ${selectedName}`}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={toggle}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (!open) toggle()
                }
              }}
              className={`${TAB_BASE} inline-flex max-w-full items-center gap-1 text-ink hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-accent ${
                open ? 'bg-[var(--selected)]' : ''
              }`}
            >
              <span className="truncate">{selectedName}</span>
              <Icon name="chevronDown" size={14} className="shrink-0 text-faint" />
            </button>
          )}
        >
          {(close) => (
            <SpaceOptions
              spaces={spaces}
              selectedId={selectedId}
              onSelect={onSelect}
              close={close}
              restoreFocus={() => triggerRef.current?.focus({ preventScroll: true })}
            />
          )}
        </Popover>
      ) : (
        <div role="tablist" aria-label="Spaces" className={`flex items-center ${TAB_GAP}`}>
          {spaces.map((space, index) => {
            const isSelected = space.id === selectedId
            const isDropTarget = pageDropTargetId === space.id && !isSelected
            return (
              <button
                key={space.id}
                ref={(node) => { tabRefs.current[index] = node }}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => { if (!isSelected) onSelect(space.id) }}
                onKeyDown={(event) => onTabKeyDown(index, event)}
                onDragOver={(event) => onTabDragOver?.(space.id, event)}
                onDragLeave={(event) => onTabDragLeave?.(space.id, event)}
                onDrop={(event) => onTabDrop?.(space.id, event)}
                className={`${TAB_BASE} focus-visible:outline-2 focus-visible:outline-accent ${
                  isSelected
                    ? 'bg-[var(--selected)] text-ink'
                    : isDropTarget
                      ? 'bg-[var(--hover)] text-ink ring-1 ring-inset ring-accent'
                      : 'text-faint hover:bg-[var(--hover)] hover:text-muted'
                }`}
              >
                {space.name}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function SpaceOptions({ spaces, selectedId, onSelect, close, restoreFocus }: {
  spaces: Space[]
  selectedId: string
  onSelect: (id: string) => void
  close: () => void
  restoreFocus: () => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef({ text: '', time: 0 })

  useEffect(() => {
    // Wait until the popover has positioned and revealed its panel.
    const frame = requestAnimationFrame(() => {
      const selected = listRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      selected?.focus({ preventScroll: true })
      selected?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let next = index
    if (event.key === 'ArrowDown') next = (index + 1) % buttons.length
    else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'Tab') {
      // Let the browser continue from the trigger in the sidebar's tab order.
      close()
      restoreFocus()
      return
    }
    else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      restoreFocus()
      return
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now()
      const text = (now - searchRef.current.time < 500 ? searchRef.current.text : '') + event.key.toLocaleLowerCase()
      searchRef.current = { text, time: now }
      const prefix = Array.from(text).every((character) => character === text[0]) ? text[0] : text
      for (let offset = 1; offset <= spaces.length; offset++) {
        const candidate = (index + offset) % spaces.length
        if (spaces[candidate].name.toLocaleLowerCase().startsWith(prefix)) { next = candidate; break }
      }
    } else return
    event.preventDefault()
    buttons[next]?.focus()
  }

  return (
    <div ref={listRef} onKeyDown={onKeyDown}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}
      className="max-h-[min(320px,calc(100dvh-32px))] overflow-y-auto overscroll-contain"
    >
      {spaces.map((space) => (
        <button key={space.id} type="button" role="menuitemradio" aria-checked={space.id === selectedId} tabIndex={-1}
          onClick={() => { close(); restoreFocus(); onSelect(space.id) }}
          className="flex w-full cursor-default items-center gap-3 rounded-md px-2 py-1.5 text-left text-ink transition-colors hover:bg-[var(--hover)] focus-visible:bg-[var(--hover)] focus:outline-none pointer-coarse:py-2"
        >
          <span className="min-w-0 flex-1 truncate">{space.name}</span>
          <span className="grid size-4 shrink-0 place-items-center text-muted">
            {space.id === selectedId && <Icon name="check" size={14} />}
          </span>
        </button>
      ))}
    </div>
  )
}
