import Tesseract from 'tesseract.js';

export interface TesseractAssets {
  /** tesseract.js worker script (`worker.min.js`). */
  workerUrl: string;
  /** Folder holding the tesseract.js-core `*-lstm.wasm.js` builds; the best one for the CPU is picked. */
  coreUrl: string;
  /** Folder holding `<lang>.traineddata.gz`. */
  langUrl: string;
}

export interface Recognition {
  text: string;
  /** One-page, text-only PDF from Tesseract's own renderer (invisible GlyphLessFont text). */
  layerPdf: Uint8Array;
  /** Mean word confidence, 0-100. */
  confidence: number;
}

export type TesseractWorker = Tesseract.Worker;

/**
 * Cache key for the language model in IndexedDB. Includes the model family and version so
 * swapping the model can never serve a stale copy. Deliberately brand-neutral.
 */
const MODEL_CACHE_KEY = 'tessdata_fast-4.1.0';

export const defaultWorkerCount = (): number =>
  Math.max(1, Math.min((globalThis.navigator?.hardwareConcurrency ?? 4) - 1, 8));

export function startWorkers(
  count: number,
  assets: TesseractAssets,
  langs = 'eng',
): Promise<TesseractWorker[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const worker = await Tesseract.createWorker(langs, Tesseract.OEM.LSTM_ONLY, {
        workerPath: assets.workerUrl,
        corePath: assets.coreUrl,
        langPath: assets.langUrl,
        cachePath: MODEL_CACHE_KEY,
      });
      // Tesseract's library API defaults to PSM 6 (one uniform block of text); the `tesseract`
      // command line - and therefore ocrmypdf - uses PSM 3 (automatic layout analysis). Without
      // this, multi-column pages are read straight across columns.
      await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO });
      return worker;
    }),
  );
}

export async function recognize(worker: TesseractWorker, image: Blob, dpi: number): Promise<Recognition> {
  // Tell Tesseract the real resolution: it sizes the text layer and tunes layout analysis by it.
  await worker.setParameters({ user_defined_dpi: String(dpi) });
  const { data } = await worker.recognize(image, { pdfTextOnly: true }, { text: true, pdf: true });
  if (!data.pdf) throw new Error('Tesseract returned no text layer');
  return {
    text: data.text ?? '',
    layerPdf: new Uint8Array(data.pdf),
    confidence: data.confidence ?? 0,
  };
}
