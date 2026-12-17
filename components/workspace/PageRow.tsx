'use client'

import { Icon } from '@/components/ui/Icon'
import type { PageRow } from '@/lib/db/schema'

/** The part of a sidebar row that opens the page: its icon, where it has one,
 *  and its title. Shared by the page tree and the starred section. */
export function PageRowButton({
  page,
  isOpen,
  onOpen,
  icon = true,
}: {
  page: PageRow
  isOpen: boolean
  onOpen: (id: string) => void
  /** Off for a tree row with sub-pages, whose chevron stands in its place. */
  icon?: boolean
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(page.id)}
      className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[14.5px] pointer-coarse:text-[16px]"
    >
      {icon && (
        <span className="grid size-5 shrink-0 place-items-center">
          <Icon name="file" size={15} className="text-muted" />
        </span>
      )}
      <span
        className={`truncate ${isOpen ? 'font-medium text-ink' : '[font-weight:var(--body-weight)] text-ink'}`}
      >
        {page.title || 'Untitled'}
      </span>
    </button>
  )
}

/** A row's action menu trigger. Shown on hover, keyboard focus, or while its
 *  menu is open; on a touch screen it stays visible, a little faded until
 *  opened. Hidden, it takes no width, so a long title runs to the row's edge. */
export function RowActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex w-0 shrink-0 items-center overflow-hidden opacity-0 transition-opacity group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100 focus-within:w-auto focus-within:overflow-visible focus-within:opacity-100 has-[[data-open]]:w-auto has-[[data-open]]:overflow-visible has-[[data-open]]:opacity-100 has-[[data-busy]]:w-auto has-[[data-busy]]:overflow-visible has-[[data-busy]]:opacity-100 pointer-coarse:w-auto pointer-coarse:overflow-visible pointer-coarse:opacity-100 pointer-coarse:[&>button:not([data-open]):not([data-busy])]:opacity-40">
      {children}
    </div>
  )
}
