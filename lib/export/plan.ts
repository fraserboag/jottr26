import { bySortKey } from '@/lib/db/pages'
import type { PageRow } from '@/lib/db/schema'

export interface ExportEntry {
  page: PageRow
  /** Forward-slash path inside the downloaded ZIP archive, always ending in .pdf. */
  zipPath: string
}

export interface ExportPlan {
  /** Filename for the downloaded archive, always ending in .zip. */
  archiveName: string
  /** Root page first, followed by all descendant subpages in sidebar tree order. */
  entries: ExportEntry[]
}

/** Characters forbidden on FAT32/exFAT thumb drives, Windows, or macOS paths. */
const FORBIDDEN_CHARS = /[<>:"/\\|?*\x00-\x1f\x7f]/g
const MAX_STEM_LENGTH = 100

/** Turns a page title into a safe filename stem for APFS, FAT32 and exFAT drives. */
export function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(FORBIDDEN_CHARS, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, MAX_STEM_LENGTH)
    .replace(/\.+$/, '')
    .trim()
  return cleaned || 'Untitled'
}

/** Case-insensitive deduplication so files never collide on APFS, FAT32 or exFAT. */
function claimStem(base: string, used: Set<string>): string {
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase())
    return base
  }
  let n = 2
  while (true) {
    const suffix = ` (${n})`
    const candidate = `${base.slice(0, MAX_STEM_LENGTH - suffix.length).trim()}${suffix}`
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase())
      return candidate
    }
    n += 1
  }
}

/** Plans the ZIP archive name and per-page PDF paths for a page and all of its
 *  live descendants in sidebar order.
 *
 *  A leaf page sits at the root of its ZIP (`Title.pdf`) so unpacking on macOS
 *  yields a single PDF without an extra folder. A page with subpages gets a
 *  top-level folder (`Title/Title.pdf`, `Title/Subpage.pdf`, ...) mirroring
 *  the page tree. */
export function planExport(rootId: string, pages: readonly PageRow[]): ExportPlan {
  const sorted = [...pages].sort(bySortKey)
  const byId = new Map<string, PageRow>()
  const childrenOf = new Map<string, PageRow[]>()

  for (const page of sorted) {
    byId.set(page.id, page)
  }

  const root = byId.get(rootId)
  if (!root) throw new Error('Page not found.')

  for (const page of sorted) {
    if (!page.parentId || page.workspaceId !== root.workspaceId || !byId.has(page.parentId)) continue
    let list = childrenOf.get(page.parentId)
    if (!list) {
      list = []
      childrenOf.set(page.parentId, list)
    }
    list.push(page)
  }

  const rootStem = sanitizeFileName(root.title)
  const archiveName = `${rootStem}.zip`
  const visited = new Set<string>([root.id])
  const rootChildren = (childrenOf.get(root.id) ?? []).filter((child) => !visited.has(child.id))

  if (rootChildren.length === 0) {
    return {
      archiveName,
      entries: [{ page: root, zipPath: `${rootStem}.pdf` }],
    }
  }

  const entries: ExportEntry[] = [{ page: root, zipPath: `${rootStem}/${rootStem}.pdf` }]

  const walk = (children: PageRow[], dir: string, parentStem: string) => {
    // Reserve the parent's own PDF filename so a child with the same title
    // doesn't overwrite it inside the parent's folder.
    const used = new Set<string>([parentStem.toLowerCase()])

    for (const child of children) {
      if (visited.has(child.id)) continue
      visited.add(child.id)
      const stem = claimStem(sanitizeFileName(child.title), used)
      const grandchildren = (childrenOf.get(child.id) ?? []).filter((grand) => !visited.has(grand.id))
      if (grandchildren.length === 0) {
        entries.push({ page: child, zipPath: `${dir}/${stem}.pdf` })
      } else {
        const subdir = `${dir}/${stem}`
        entries.push({ page: child, zipPath: `${subdir}/${stem}.pdf` })
        walk(grandchildren, subdir, stem)
      }
    }
  }

  walk(rootChildren, rootStem, rootStem)
  return { archiveName, entries }
}
