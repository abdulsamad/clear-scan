import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import {
  defaultWorkerCount,
  recognize,
  startWorkers,
  type TesseractAssets,
  type TesseractWorker,
} from './engine/tesseract';
import { analysePage, existingText, hasRealText } from './classify';
import { removeUnreachableObjects, shareIdenticalFonts } from './compact';
import { graftLayer } from './graft';
import type { FormMemo } from './strip/page';
import { DEFAULT_LANGUAGES } from './langs/catalog';
import { modelHash } from './langs/models';
import { prepareEngine } from './prepare';
import { type CanvasFactory, renderPage } from './render';
import { jobKey, openPageStore, type PageStore } from './store';

export interface OcrAssets {
  tesseract: TesseractAssets;
  /** pdf.js worker module (`pdf.worker.min.mjs`). */
  pdfjsWorkerUrl: string;
  /** Folder with pdf.js data: `wasm/` (JPEG 2000, JBIG2 decoders), `iccs/`, `standard_fonts/`, `cmaps/`. */
  pdfjsDataUrl: string;
  /** Folder with the bundled `<code>.traineddata.gz` models (other languages come from jsDelivr). */
  modelsUrl: string;
  /**
   * Byte size of runtime files by URL, so downloads can show a percentage (compressed responses
   * carry no usable Content-Length). Optional: without it, progress counts bytes as they come.
   */
  sizes?: Readonly<Record<string, number>>;
}

export type OcrStage =
  'downloading' | 'opening' | 'starting-engine' | 'recognizing' | 'assembling' | 'saving';

export interface OcrProgress {
  stage: OcrStage;
  /** Pages finished in the current stage; for 'downloading', bytes received (and `total` bytes expected). */
  done: number;
  total: number;
  /** During recognition: pages restored from an earlier, interrupted run (already in `done`). */
  restored?: number;
}

export interface OcrOptions {
  assets: OcrAssets;
  createCanvas: CanvasFactory;
  onProgress?: (progress: OcrProgress) => void;
  signal?: AbortSignal;
  /** Parallel OCR workers. Defaults to CPU cores - 1, capped at 8. */
  workers?: number;
  /** Tesseract language codes (see langs/catalog.ts). Defaults to English. */
  languages?: readonly string[];
  /** OCR every page, even ones that already have real (visible) text. Off by default. */
  forceOcr?: boolean;
  /** Save each finished page and reuse saved pages of the same job (IndexedDB). On by default. */
  resume?: boolean;
}

export interface PageResult {
  index: number;
  text: string;
  /** Tesseract's text-only layer; `null` when the page already had real text and was kept as is. */
  layerPdf: Uint8Array | null;
  /** Mean word confidence 0-100; `null` for pages that were not OCR'd. */
  confidence: number | null;
}

export interface OcrResult {
  /** The original PDF with a fresh text layer. */
  pdf: Uint8Array;
  /** All page texts, separated by form feeds (like `ocrmypdf --sidecar`). */
  text: string;
  pages: { text: string; confidence: number | null; ocr: boolean }[];
  /** OCR'd pages on which no text was found. */
  emptyPages: number;
  /** Pages that already had real text and were left exactly as they were. */
  keptPages: number;
  /** Pages whose results were restored from an earlier, interrupted run. */
  restoredPages: number;
  /** Identifies this job's saved results (pass to `forgetJob` once the user has the file). */
  jobKey: string | null;
  seconds: number;
}

export class OcrError extends Error {
  constructor(
    message: string,
    readonly code: 'encrypted' | 'unreadable' | 'engine',
  ) {
    super(message);
    this.name = 'OcrError';
  }
}

const abortError = () => new DOMException('Cancelled', 'AbortError');

/** Settle with `promise`, or reject as soon as `signal` aborts (the work itself may carry on). */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Make a scanned PDF searchable: re-OCR every page and replace its hidden text layer.
 * Page images and visible content are never modified.
 *
 * Two phases: recognition (parallel workers -> plain `PageResult`s) and assembly (strip old
 * text, overlay new layers, save). Keeping them apart lets results be stored and resumed.
 */
export async function ocrPdf(bytes: Uint8Array, options: OcrOptions): Promise<OcrResult> {
  const { assets, createCanvas, onProgress = () => {}, signal } = options;
  const started = performance.now();
  const throwIfAborted = () => {
    if (signal?.aborted) throw abortError();
  };

  // First the engine and language models: downloaded once, then served from the browser's caches
  // (and usually already preloaded by the page). The pdf.js worker is among them.
  const languages = options.languages?.length ? options.languages : DEFAULT_LANGUAGES;
  onProgress({ stage: 'downloading', done: 0, total: 0 });
  const models = await raceAbort(
    prepareEngine(assets, languages, ({ loaded, total }) =>
      onProgress({ stage: 'downloading', done: loaded, total }),
    ),
    signal,
  );

  onProgress({ stage: 'opening', done: 0, total: 0 });
  const output = await openForEditing(bytes);
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js transfers the buffer to its worker
    wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
    iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    standardFontDataUrl: `${assets.pdfjsDataUrl}standard_fonts/`,
    cMapUrl: `${assets.pdfjsDataUrl}cmaps/`,
    // Page images come to this thread as plain pixel data, not as ImageBitmaps made in pdf.js's
    // worker: WebKit kept those bitmaps alive (~15 MB per scanned page) even after `destroy()`.
    isOffscreenCanvasSupported: false,
  });

  let workers: TesseractWorker[] = [];
  const terminateWorkers = () => Promise.allSettled(workers.map((w) => w.terminate()));
  // Terminating a Tesseract worker leaves its in-flight job unresolved, so every wait below
  // races against the signal to stop promptly on cancel.
  const onAbort = () => void terminateWorkers();
  signal?.addEventListener('abort', onAbort, { once: true });
  // Not Promise.race against one shared never-settling promise: each race leaves a reaction on it
  // that keeps its result reachable, so every page's rendered image (~25 MB) stayed in memory until
  // the job ended. raceAbort drops its listener as soon as the wait settles.
  const unlessAborted = <T>(promise: Promise<T>) => raceAbort(promise, signal);

  const results: PageResult[] = [];
  let total = 0;
  let restoredPages = 0;
  let job: string | null = null;
  let store: PageStore | null = null;
  try {
    const source = await loadingTask.promise;
    total = source.numPages;
    throwIfAborted();

    // Resume: reuse results an interrupted run of this exact job saved (same file, models, options).
    if (options.resume !== false) {
      job = await unlessAborted(
        jobKey(bytes, { modelHashes: languages.map(modelHash), forceOcr: Boolean(options.forceOcr) }),
      );
      store = await unlessAborted(openPageStore(job));
      for (const saved of (await store?.saved()) ?? []) {
        if (saved.index < total) results[saved.index] = saved;
      }
      restoredPages = results.filter(Boolean).length;
    }
    const pending = Array.from({ length: total }, (_, i) => i).filter((i) => !results[i]);

    if (pending.length) {
      onProgress({ stage: 'starting-engine', done: 0, total });
      const starting = startWorkers(
        Math.min(options.workers ?? defaultWorkerCount(), pending.length),
        assets.tesseract,
        models,
      );
      // If cancelled while workers start, still terminate them once they exist.
      starting.then(
        (started) => {
          if (signal?.aborted) for (const w of started) void w.terminate();
        },
        () => {},
      );
      workers = await unlessAborted(starting);
    }

    // Phase 1: recognition. Each worker pulls the next pending page until none are left;
    // every finished page is saved right away so an interrupted job can resume.
    let next = 0;
    let done = restoredPages;
    onProgress({ stage: 'recognizing', done, total, restored: restoredPages });
    const finish = async (result: PageResult) => {
      results[result.index] = result;
      await store?.save(result);
      done++;
      onProgress({ stage: 'recognizing', done, total, restored: restoredPages });
    };
    const work = async (worker: TesseractWorker) => {
      while (next < pending.length) {
        throwIfAborted();
        const index = pending[next++] as number;
        if (!options.forceOcr) {
          const page = await unlessAborted(source.getPage(index + 1));
          if (hasRealText(await unlessAborted(analysePage(page)))) {
            // Born-digital page: its text is already real. Keep the page exactly as it is.
            const text = await unlessAborted(existingText(page));
            await finish({ index, text, layerPdf: null, confidence: null });
            continue;
          }
        }
        const { image, dpi } = await unlessAborted(renderPage(source, index + 1, createCanvas));
        const recognition = await unlessAborted(recognize(worker, image, dpi));
        await finish({ index, ...recognition });
      }
    };
    await Promise.all(workers.map(work));
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    store?.close();
    await terminateWorkers();
    await loadingTask.destroy();
  }

  // Phase 2: assembly.
  const forms: FormMemo = new Map();
  const layers = [];
  for (const [i, page] of results.entries()) {
    throwIfAborted();
    if (page.layerPdf) layers.push(await graftLayer(output, page.index, page.layerPdf, forms));
    onProgress({ stage: 'assembling', done: i + 1, total });
  }

  onProgress({ stage: 'saving', done: total, total });
  // Size clean-up: one shared copy of the text-layer font, and no orphaned objects (old content
  // streams and fonts that stripping left unreferenced).
  shareIdenticalFonts(output, layers);
  removeUnreachableObjects(output);
  const pdf = await output.save({ useObjectStreams: false });
  // Cancelled while saving: never hand back a result the user asked to discard.
  throwIfAborted();
  const pages = results.map(({ text, confidence, layerPdf }) => ({
    text,
    confidence,
    ocr: layerPdf !== null,
  }));
  return {
    pdf,
    text: pages.map((p) => p.text).join('\f'),
    pages,
    emptyPages: pages.filter((p) => p.ocr && !p.text.trim()).length,
    keptPages: pages.filter((p) => !p.ocr).length,
    restoredPages,
    jobKey: job,
    seconds: (performance.now() - started) / 1000,
  };
}

/** pdf-lib opens the file first: it gives the clearest errors for encrypted or broken PDFs. */
async function openForEditing(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/encrypted/i.test(message)) {
      throw new OcrError(
        'This PDF is password-protected or encrypted. Remove the protection and try again.',
        'encrypted',
      );
    }
    throw new OcrError(`Could not read this PDF: ${message}`, 'unreadable');
  }
}
