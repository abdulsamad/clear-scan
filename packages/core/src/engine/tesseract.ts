import Tesseract from 'tesseract.js';
import type { LoadedModel } from '../langs/models';

export interface TesseractAssets {
  /** tesseract.js worker script (`worker.min.js`). */
  workerUrl: string;
  /** Folder holding the tesseract.js-core `*-lstm.wasm.js` builds; the best one for the CPU is picked. */
  coreUrl: string;
}

export interface Recognition {
  text: string;
  /** One-page, text-only PDF from Tesseract's own renderer (invisible GlyphLessFont text). */
  layerPdf: Uint8Array;
  /** Mean word confidence, 0-100. */
  confidence: number;
}

export type TesseractWorker = Tesseract.Worker;

export const defaultWorkerCount = (): number =>
  Math.max(1, Math.min((globalThis.navigator?.hardwareConcurrency ?? 4) - 1, 8));

/**
 * Start `count` workers with the given, already verified models (see langs/models.ts). Models are
 * handed over as bytes, so Tesseract.js never downloads or caches anything itself.
 */
export function startWorkers(
  count: number,
  assets: TesseractAssets,
  models: readonly LoadedModel[],
): Promise<TesseractWorker[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const worker = await Tesseract.createWorker([...models], Tesseract.OEM.LSTM_ONLY, {
        workerPath: assets.workerUrl,
        corePath: assets.coreUrl,
        cacheMethod: 'none',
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
