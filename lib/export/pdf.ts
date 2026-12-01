import type { TDocumentDefinitions } from 'pdfmake/interfaces'

type PdfMakeModule = typeof import('pdfmake/build/pdfmake')

let pdfMakePromise: Promise<PdfMakeModule> | null = null

/** Loads pdfmake and registers Roboto (Unicode body) + Courier (monospace code)
 *  once per session. Kept behind a dynamic import so startup never pays for it. */
async function loadPdfMake(): Promise<PdfMakeModule> {
  if (!pdfMakePromise) {
    pdfMakePromise = (async () => {
      const [pdfMakeMod, robotoMod, courierMod] = await Promise.all([
        import('pdfmake/build/pdfmake'),
        import('pdfmake/build/fonts/Roboto.js'),
        import('pdfmake/build/standard-fonts/Courier.js'),
      ])
      const pdfMake = ('default' in pdfMakeMod ? pdfMakeMod.default : pdfMakeMod) as PdfMakeModule
      const roboto = 'default' in robotoMod ? robotoMod.default : robotoMod
      const courier = 'default' in courierMod ? courierMod.default : courierMod
      pdfMake.addFontContainer(roboto)
      pdfMake.addFontContainer(courier)
      return pdfMake
    })().catch((error) => {
      pdfMakePromise = null
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new Error('Export needs a connection once after an update, then works offline.')
      }
      throw error
    })
  }
  return pdfMakePromise
}

/** Renders a pdfmake document definition to raw PDF bytes. */
export async function renderPdf(docDef: TDocumentDefinitions): Promise<Uint8Array> {
  const pdfMake = await loadPdfMake()
  const buffer = await pdfMake.createPdf(docDef).getBuffer()
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}
