import { buildPdfDocument } from './docDef'
import { loadExportPages } from './load'
import { renderPdf } from './pdf'
import { buildZip, type ZipEntry } from './zip'

function triggerDownload(bytes: Uint8Array, fileName: string, mimeType: string) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Give the browser a moment to hand the blob off to its download manager.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Exports a page (and all of its live subpages, each as a separate PDF) as a
 *  ZIP archive ready for long-term archiving. */
export async function exportPageAsZip(pageId: string): Promise<void> {
  const exportedAt = new Date()
  const baseUrl = typeof window !== 'undefined' ? window.location.href : undefined
  const loaded = await loadExportPages(pageId)

  const zipEntries: ZipEntry[] = []
  for (const item of loaded.pages) {
    const docDef = buildPdfDocument({
      doc: item.doc,
      fallbackTitle: item.page.title,
      breadcrumb: item.breadcrumb,
      subpages: item.subpages,
      exportedAt,
      baseUrl,
    })
    const pdfBytes = await renderPdf(docDef)
    zipEntries.push({ path: item.zipPath, data: pdfBytes })
  }

  const zipBytes = buildZip(zipEntries, exportedAt)
  triggerDownload(zipBytes, loaded.archiveName, 'application/zip')
}
