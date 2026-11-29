import Tesseract from 'tesseract.js';
import type { LoadedModel } from '../langs/models';

export interface TesseractAssets {
  /** tesseract.js worker script (`worker.min.js`). */
  workerUrl: string;
  /** Folder holding the tesseract.js-core `*-lstm.wasm.js` builds (the best one for the CPU is picked), or one build's URL. */
  coreUrl: string;
}

export interface Recognition {
  text: string;
  /** One-page, text-only PDF from Tesseract's own renderer (invisible GlyphLessFont text). */
  layerPdf: Uint8Array;
  /** Mean word confidence, 0-100. */
  confidence: number;
  /**
   * How far the page's text is tilted, in degrees counter-clockwise. Tesseract read a straightened
   * copy of the image and built `layerPdf` against it, so the layer must be turned back by this much
   * (around its centre) to line up with the page. 0 when the tilt is under ~0.3 degrees: read as is.
   */
  skew: number;
}

export type TesseractWorker = Tesseract.Worker;

// Tiny WebAssembly modules that only validate where the instruction set exists. Same probes, and
// the same choice below, as tesseract.js makes inside its worker (via wasm-feature-detect,
// Apache-2.0), made here instead so the file can be downloaded - and preloaded - ahead of time.
const SIMD_PROBE = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98,
  11,
];
const RELAXED_SIMD_PROBE = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2,
  253, 15, 253, 128, 2, 11,
];
const supports = (probe: number[]) => {
  try {
    return WebAssembly.validate(new Uint8Array(probe));
  } catch {
    return false;
  }
};

/**
 * The exact tesseract.js-core build this browser will run: relaxed-SIMD, SIMD or plain, LSTM-only.
 * `coreUrl` may already name a file (e.g. the benchmark pins one); it is then used as is.
 */
export function coreScriptUrl(coreUrl: string): string {
  if (coreUrl.endsWith('.js')) return coreUrl;
  const folder = coreUrl.endsWith('/') ? coreUrl : `${coreUrl}/`;
  const variant = supports(RELAXED_SIMD_PROBE)
    ? 'relaxedsimd-lstm'
    : supports(SIMD_PROBE)
      ? 'simd-lstm'
      : 'lstm';
  return `${folder}tesseract-core-${variant}.wasm.js`;
}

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
        // A file, not the folder: the same one prepareEngine() downloaded (and maybe preloaded).
        corePath: coreScriptUrl(assets.coreUrl),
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

/**
 * Workers that were terminated. tesseract.js 7 sends a job to a terminated worker through a null
 * reference in an async function nobody awaits: the job never settles and the page gets an unhandled
 * rejection ("null is not an object (evaluating 'e.postMessage')" in WebKit). So nothing may call a
 * worker once it is stopped, even when the stop came while this page was waiting on an earlier job.
 */
const stopped = new WeakSet<TesseractWorker>();

/** Terminate a worker. A job it was running never settles: race waits on it against the abort signal. */
export function stopWorker(worker: TesseractWorker): Promise<unknown> {
  stopped.add(worker);
  return worker.terminate();
}

const throwIfStopped = (worker: TesseractWorker) => {
  if (stopped.has(worker)) throw new Error('The OCR worker was stopped');
};

/** `image`: encoded image bytes, e.g. the PPM from `renderPage`. */
export async function recognize(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
): Promise<Recognition> {
  // Each check and the call after it happen in one go: nothing can stop the worker in between.
  throwIfStopped(worker);
  // Tell Tesseract the real resolution: it sizes the text layer and tunes layout analysis by it.
  await worker.setParameters({ user_defined_dpi: String(dpi) });
  throwIfStopped(worker);
  // Deskew (ADR 6): Tesseract measures the text's tilt during layout analysis and, from ~0.3 degrees
  // up, reads a copy of the image rotated straight (same size, around its centre). Only that copy is
  // turned; the page image in the PDF never is. Straight pages cost nothing extra: the layout found
  // while measuring is reused.
  // Tesseract.js wraps an ArrayBuffer as is (its typings omit it), then copies it to its worker.
  // A Blob it would first read back with FileReader, which fails in WebKit for very large pages.
  const { data } = await worker.recognize(
    image as unknown as Tesseract.ImageLike,
    { pdfTextOnly: true, rotateAuto: true },
    { text: true, pdf: true },
  );
  if (!data.pdf) throw new Error('Tesseract returned no text layer');
  return {
    text: data.text ?? '',
    layerPdf: new Uint8Array(data.pdf),
    confidence: data.confidence ?? 0,
    skew: ((data.rotateRadians ?? 0) * 180) / Math.PI,
  };
}
