import Tesseract from 'tesseract.js';
import type { LoadedModel } from '../langs/models';
import { halveImage, renderedPixels, type Rotation, turnImage, yieldToMain } from '../render';
import { readableRightToLeft } from './layer';
import { estimateSkew } from '../skew';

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
   * Usually Tesseract's own measurement; for steep tilts it misses, ours (ADR 16).
   */
  skew: number;
  /**
   * Degrees clockwise the page image was turned before reading, because its text ran sideways or
   * upside down (ADR 7). `layerPdf` is built against the turned image, as if the page had that much
   * more /Rotate. Applied before `skew`.
   */
  rotation: Rotation;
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
      // Rows of mostly small specks are kept, not dropped as noise: Arabic letters' dots made whole
      // lines vanish, a different one with each slight change in the pixels (ADR 40).
      // Ink is told from paper by the paper around it (Sauvola), not by one grey for the whole page:
      // on a photo of a page, or old paper, the paper in a shadow is darker than that grey, and the
      // text there was lost with it (ADR 52).
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.AUTO,
        textord_noise_rejrows: '0',
        thresholding_method: '2',
      });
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

/**
 * A page that reads as next to nothing gets a second look (ADR 16): fewer words than this, and the
 * tilt measured from its pixels is tried.
 */
const FEW_WORDS = 3;
/** Rows sharper than this many times the typical angle's: text lines, not noise or a photo. */
const MIN_SKEW_CONFIDENCE = 5;
/** A measured tilt this close to the one Tesseract used would read the same. */
const MIN_SKEW_DIFFERENCE = 1;
/**
 * The second reading is kept only if Tesseract trusts it at least this much (mean word confidence,
 * the threshold ADR 7 uses; real pages read at 60-93 there). Straightened text reads at 90 or more;
 * junk read from a photo, texture or drawing would only add invisible words to search and copy.
 */
const MIN_RETRY_CONFIDENCE = 50;
/**
 * A page read with a mean confidence below this, and at least TURN_MIN_WORDS words, may be sideways
 * or upside down (ADR 7): measured, upright pages read at 93-95 and turned ones at 33-41, and none of
 * 40 real upright scans (60-93) fell below it.
 */
const TURN_BELOW_CONFIDENCE = 50;
const TURN_MIN_WORDS = 20;
/** The orientation is chosen from quicker readings at about this resolution. */
const TURN_TEST_DPI = 150;

/**
 * Read a page image (the PPM from `renderPage`). A page whose reading looks like a turned page's is
 * also read at 150 dpi in each quarter turn, and read again at full resolution in the turn Tesseract
 * trusts most; that reading is kept if Tesseract trusts it more than the first (ADR 7).
 */
export async function recognize(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
): Promise<Recognition> {
  const first = await readStraightened(worker, image, dpi);
  if (first.confidence >= TURN_BELOW_CONFIDENCE || wordCount(first.text) < TURN_MIN_WORDS) return first;
  const rotation = await likelyRotation(worker, image, dpi);
  if (rotation === 0) return first;
  const turned = await readStraightened(worker, await turnImage(image, rotation), dpi);
  return turned.confidence > first.confidence ? { ...turned, rotation } : first;
}

/** The quarter turn (clockwise) in which Tesseract trusts a quick reading of the page most. */
async function likelyRotation(worker: TesseractWorker, image: ArrayBuffer, dpi: number): Promise<Rotation> {
  const halve = dpi >= 1.5 * TURN_TEST_DPI;
  const small = halve ? await halveImage(image) : image;
  throwIfStopped(worker);
  await worker.setParameters({ user_defined_dpi: String(Math.round(halve ? dpi / 2 : dpi)) });
  let best: { rotation: Rotation; confidence: number } = { rotation: 0, confidence: -1 };
  for (const rotation of [0, 90, 180, 270] as const) {
    const turned = rotation ? await turnImage(small, rotation) : small;
    throwIfStopped(worker);
    // Text only: no layer is built for these readings.
    const { data } = await worker.recognize(turned as unknown as Tesseract.ImageLike, {}, { text: true });
    if ((data.confidence ?? 0) > best.confidence) best = { rotation, confidence: data.confidence ?? 0 };
  }
  return best.rotation;
}

/** Read the page as it is, straightened when its text is tilted (ADR 6, ADR 16). */
async function readStraightened(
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
  const first = await read(worker, image, { rotateAuto: true });
  if (wordCount(first.text) >= FEW_WORDS) return first;
  // Tesseract finds the tilt from text edges that line up down the page, searching only ~4 degrees
  // either side of vertical. On steeper pages it finds none, reads the page as straight, and drops
  // the tilted lines: no text at all (ADR 16). Measure the tilt from the text lines themselves and,
  // if that finds one Tesseract missed, read a copy turned straight by it. Only near-empty pages
  // pay for this; on a blank page the measurement finds no ink and stops there.
  const pixels = renderedPixels(image);
  const estimate = pixels && (await estimateSkew(pixels, dpi, yieldToMain));
  if (
    !estimate ||
    estimate.confidence < MIN_SKEW_CONFIDENCE ||
    Math.abs(estimate.degrees - first.skew) < MIN_SKEW_DIFFERENCE
  ) {
    return first;
  }
  const second = await read(worker, image, { rotateRadians: (estimate.degrees * Math.PI) / 180 });
  const better = wordCount(second.text) > wordCount(first.text) && second.confidence >= MIN_RETRY_CONFIDENCE;
  return better ? second : first;
}

async function read(
  worker: TesseractWorker,
  image: ArrayBuffer,
  rotation: { rotateAuto: true } | { rotateRadians: number },
): Promise<Recognition> {
  // The worker may have been stopped while this page waited (e.g. while its tilt was measured).
  throwIfStopped(worker);
  // Tesseract.js wraps an ArrayBuffer as is (its typings omit it), then copies it to its worker, so
  // the same bytes can be read again. A Blob it would first read back with FileReader, which fails in
  // WebKit for very large pages.
  const { data } = await worker.recognize(
    image as unknown as Tesseract.ImageLike,
    { pdfTextOnly: true, ...rotation },
    { text: true, pdf: true },
  );
  if (!data.pdf) throw new Error('Tesseract returned no text layer');
  const text = data.text ?? '';
  return {
    text,
    // Right-to-left words come out of Tesseract mirrored, and viewers copy them backwards (ADR 30).
    layerPdf: await readableRightToLeft(new Uint8Array(data.pdf), text),
    confidence: data.confidence ?? 0,
    // The angle the copy Tesseract read was turned by: its own measurement, or the one passed in.
    skew: ((data.rotateRadians ?? 0) * 180) / Math.PI,
    rotation: 0,
  };
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
