import type { PDFPage } from 'pdf-lib';
import {
  defaultWorkerCount,
  recognize,
  startWorkers,
  hasFailed,
  stopWorker,
  type TesseractAssets,
  type TesseractWorker,
} from './engine/tesseract';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { DoubtfulWord } from './doubtful';
import { analysePage, existingText, hasRealText, repeatsVisibleText } from './classify';
import { removeUnreachableObjects, saveCompact, shareIdenticalFonts } from './compact';
import { encryptionOf } from './encryption';
import { graftLayer } from './graft';
import { openForEditing, openForRendering } from './open';
import { pageList } from './pages';
import { type FormMemo, pacer, prepareForms } from './strip/page';
import { DEFAULT_LANGUAGES } from './langs/catalog';
import { modelHash } from './langs/models';
import { prepareEngine } from './prepare';
import { cleanForReading } from './clean';
import {
  type CanvasFactory,
  readingDpi,
  renderedPixels,
  renderPage,
  type Rotation,
  yieldToMain,
} from './render';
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
  /**
   * Save each finished page and reuse saved pages of the same job (IndexedDB). On by default, and
   * always off for a file that needs a password: its text is never kept unprotected (ADR 53).
   */
  resume?: boolean;
  /**
   * The password of a file that needs one to open (ADR 53). It is used to open the file in memory,
   * never kept or sent anywhere; the output needs the same password (`removePassword` takes it off).
   */
  password?: string | undefined;
  /**
   * The file's name, kept with saved progress on this device only (never sent anywhere), so an app can
   * say which file stopped part-way (ADR 47).
   */
  fileName?: string;
}

export interface PageResult {
  index: number;
  text: string;
  /** Tesseract's text-only layer; `null` when the page already had real text and was kept as is. */
  layerPdf: Uint8Array | null;
  /** Mean word confidence 0-100; `null` for pages that were not OCR'd. */
  confidence: number | null;
  /** Degrees counter-clockwise the page's text was tilted and straightened for reading; 0 if not. */
  skew: number;
  /** Degrees clockwise the page was turned for reading: its text ran sideways or upside down (ADR 7). */
  rotation: Rotation;
  /** No text was read, though the page has marks the size of writing, in rows: worth a look (ADR 57). */
  unreadInk: boolean;
  /** The words Tesseract was unsure of, in reading order, and where they are on the page (ADR 68). */
  doubtful: DoubtfulWord[];
}

export interface OcrResult {
  /** The original PDF with a fresh text layer. */
  pdf: Uint8Array;
  /** All page texts, separated by form feeds (like `ocrmypdf --sidecar`). */
  text: string;
  /**
   * `failed`: the page couldn't be read; it is in the PDF as it was, and its text is empty.
   * `unreadInk`: read, and no text found, though the page has marks the size of writing (ADR 57).
   * Such a page is not blank to look at, and is among `emptyPages`.
   * `doubtful`: the words Tesseract was unsure of, and where they are on the page (ADR 68).
   */
  pages: {
    text: string;
    confidence: number | null;
    ocr: boolean;
    skew: number;
    rotation: Rotation;
    failed: boolean;
    unreadInk: boolean;
    doubtful: DoubtfulWord[];
  }[];
  /**
   * Pages that couldn't be read (0-based), with what each failed with, for the console (ADR 28). The
   * job only fails when every page does.
   */
  failures: { index: number; error: unknown }[];
  /** OCR'd pages on which no text was found. */
  emptyPages: number;
  /** Pages that already had real text and were left exactly as they were (failed pages not included). */
  keptPages: number;
  /** Pages whose results were restored from an earlier, interrupted run. */
  restoredPages: number;
  /** Identifies this job's saved results (pass to `forgetJob` once the user has the file). */
  jobKey: string | null;
  seconds: number;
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
  const output = await openForEditing(bytes, options.password);
  // pdf.js transfers the buffer to its worker, so it gets a copy.
  const loadingTask = openForRendering(bytes.slice(), assets, output, createCanvas);

  let workers: TesseractWorker[] = [];
  const terminateWorkers = () => Promise.allSettled(workers.map(stopWorker));
  // Terminating a Tesseract worker leaves its in-flight job unresolved, so every wait below
  // races against the signal to stop promptly on cancel.
  const onAbort = () => void terminateWorkers();
  signal?.addEventListener('abort', onAbort, { once: true });
  // Not Promise.race against one shared never-settling promise: each race leaves a reaction on it
  // that keeps its result reachable, so every page's rendered image (~25 MB) stayed in memory until
  // the job ended. raceAbort drops its listener as soon as the wait settles.
  const unlessAborted = <T>(promise: Promise<T>) => raceAbort(promise, signal);

  const results: PageResult[] = [];
  const failures: OcrResult['failures'] = [];
  let pageObjects: PDFPage[] = [];
  let total = 0;
  let restoredPages = 0;
  let job: string | null = null;
  let store: PageStore | null = null;
  try {
    const source = await loadingTask.promise;
    // The pages pdf.js reads, matched to pdf-lib's copy by object: grafting by page number puts text
    // on the wrong page, or fails, when the two read a damaged page tree differently (ADR 20).
    pageObjects = await unlessAborted(pageList(source, output));
    total = pageObjects.length;
    throwIfAborted();

    // Resume: reuse results an interrupted run of this exact job saved (same file, models, options).
    if (options.resume !== false && !encryptionOf(output)?.password) {
      job = await unlessAborted(
        jobKey(bytes, {
          modelHashes: models.map(({ code }) => modelHash(code)),
          forceOcr: Boolean(options.forceOcr),
        }),
      );
      store = await unlessAborted(
        openPageStore(job, {
          name: options.fileName,
          pages: total,
          languages,
          force: Boolean(options.forceOcr),
        }),
      );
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
          if (signal?.aborted) for (const w of started) void stopWorker(w);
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
    const read = async (index: number, worker: TesseractWorker): Promise<PageResult> => {
      // Born-digital page: its text is already real. Keep the page exactly as it is.
      const kept = async (page: PDFPageProxy): Promise<PageResult> => {
        const text = await unlessAborted(existingText(page));
        return {
          index,
          text,
          layerPdf: null,
          confidence: null,
          skew: 0,
          rotation: 0,
          unreadInk: false,
          doubtful: [],
        };
      };
      // Analysed even when OCR is forced: the page is read at its scan's resolution (ADR 38).
      const page = await unlessAborted(source.getPage(index + 1));
      const content = await unlessAborted(analysePage(page));
      if (!options.forceOcr && hasRealText(content)) return kept(page);
      const { image, dpi } = await unlessAborted(
        renderPage(source, index + 1, createCanvas, readingDpi(content.scanDpi)),
      );
      // This image is only Tesseract's copy: specks and broken strokes are cleaned from it (ADR 52).
      // The page in the output keeps its own pixels. Cleaning only helps reading, so a page it fails
      // on (out of memory on a huge page) is read as it is, not failed. Cancel stops it between steps.
      const pixels = renderedPixels(image);
      if (pixels) {
        const pause = async () => {
          await yieldToMain();
          throwIfAborted();
        };
        await unlessAborted(cleanForReading(pixels, dpi, pause)).catch((error: unknown) => {
          if (signal?.aborted) throw error;
        });
      }
      const recognition = await unlessAborted(recognize(worker, image, dpi));
      // Real text over an image that covers most of the page: if OCR read only that text again, the
      // page had real text after all (ADR 29).
      if (!options.forceOcr && repeatsVisibleText(content, recognition.text)) return kept(page);
      return { index, ...recognition };
    };
    // A page that fails is kept as it was, and the other pages are still read (ADR 28). It isn't
    // saved, so a run of the same job tries it again. Its worker is replaced: after a failure inside
    // Tesseract (out of memory, an abort in its WebAssembly) a worker may fail every later page.
    const replaceWorker = async (slot: number) => {
      void stopWorker(workers[slot] as TesseractWorker).catch(() => {});
      const starting = startWorkers(1, assets.tesseract, models);
      starting.then(
        (started) => {
          if (signal?.aborted) for (const w of started) void stopWorker(w);
        },
        () => {},
      );
      const [fresh] = await unlessAborted(starting);
      workers[slot] = fresh as TesseractWorker;
    };
    const work = async (slot: number) => {
      while (next < pending.length) {
        throwIfAborted();
        const index = pending[next++] as number;
        let result: PageResult;
        try {
          result = await read(index, workers[slot] as TesseractWorker);
        } catch (error) {
          if (signal?.aborted) throw abortError();
          failures.push({ index, error });
          results[index] = {
            index,
            text: '',
            layerPdf: null,
            confidence: null,
            skew: 0,
            rotation: 0,
            unreadInk: false,
            doubtful: [],
          };
          done++;
          onProgress({ stage: 'recognizing', done, total, restored: restoredPages });
          await replaceWorker(slot);
          continue;
        }
        await finish(result);
        // The page is read, but its worker failed at something extra on the way (ADR 65).
        if (hasFailed(workers[slot] as TesseractWorker) && next < pending.length) await replaceWorker(slot);
      }
    };
    await Promise.all(workers.map((_, slot) => work(slot)));
    // Nothing to deliver: fail as before, with the first page's error.
    if (failures.length === total) throw failures.sort((a, b) => a.index - b.index)[0]?.error;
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
  // Before any page changes: how the document draws its forms (ADR 18). The pages are pageList's
  // leaves, the very objects grafted below; a page object listed twice is one leaf (ADR 20).
  const leaves = [...new Set(pageObjects.map((page) => page.node))];
  const ocrLeaves = [
    ...new Set(
      results.flatMap((result) => (result.layerPdf ? [(pageObjects[result.index] as PDFPage).node] : [])),
    ),
  ];
  await prepareForms(output, forms, leaves, ocrLeaves, { signal });
  const layers = [];
  // A page object listed twice in the page tree is one page: it gets one text layer.
  const grafted = new Set<PDFPage>();
  // Placing thousands of layers takes seconds: the page must show its progress, and Cancel must work.
  const pace = pacer(signal);
  for (const [i, result] of results.entries()) {
    await pace();
    const page = pageObjects[result.index] as PDFPage;
    if (result.layerPdf && !grafted.has(page)) {
      grafted.add(page);
      layers.push(await graftLayer(output, page, result.layerPdf, result.skew, result.rotation, forms));
    }
    onProgress({ stage: 'assembling', done: i + 1, total });
  }

  onProgress({ stage: 'saving', done: total, total });
  await yieldToMain(); // a Cancel pressed by now is seen before the clean-up, which doesn't pause
  throwIfAborted();
  // Size clean-up: one shared copy of the text-layer font, and no orphaned objects (old content
  // streams and fonts that stripping left unreferenced).
  shareIdenticalFonts(output, layers);
  removeUnreachableObjects(output);
  const pdf = await saveCompact(output);
  // Cancelled while saving: never hand back a result the user asked to discard.
  throwIfAborted();
  const failed = new Set(failures.map(({ index }) => index));
  const pages = results.map(({ index, text, confidence, layerPdf, skew, rotation, unreadInk, doubtful }) => ({
    text,
    confidence,
    ocr: layerPdf !== null,
    skew,
    rotation,
    failed: failed.has(index),
    unreadInk,
    doubtful,
  }));
  return {
    pdf,
    text: pages.map((p) => p.text).join('\f'),
    pages,
    emptyPages: pages.filter((p) => p.ocr && !p.text.trim()).length,
    keptPages: pages.filter((p) => !p.ocr && !p.failed).length,
    failures: failures.sort((a, b) => a.index - b.index),
    restoredPages,
    jobKey: job,
    seconds: (performance.now() - started) / 1000,
  };
}
