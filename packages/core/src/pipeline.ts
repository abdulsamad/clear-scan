import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import {
  defaultWorkerCount,
  recognize,
  startWorkers,
  type TesseractAssets,
  type TesseractWorker,
} from './engine/tesseract';
import { graftLayer } from './graft';
import { DEFAULT_LANGUAGES } from './langs/catalog';
import { loadModels } from './langs/models';
import { type CanvasFactory, renderPage } from './render';

export interface OcrAssets {
  tesseract: TesseractAssets;
  /** pdf.js worker module (`pdf.worker.min.mjs`). */
  pdfjsWorkerUrl: string;
  /** Folder with pdf.js data: `wasm/` (JPEG 2000, JBIG2 decoders), `iccs/`, `standard_fonts/`, `cmaps/`. */
  pdfjsDataUrl: string;
  /** Folder with the bundled `<code>.traineddata.gz` models (other languages come from jsDelivr). */
  modelsUrl: string;
}

export type OcrStage =
  'opening' | 'loading-languages' | 'starting-engine' | 'recognizing' | 'assembling' | 'saving';

export interface OcrProgress {
  stage: OcrStage;
  /** Pages finished in the current stage. */
  done: number;
  total: number;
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
}

export interface PageResult {
  index: number;
  text: string;
  layerPdf: Uint8Array;
  confidence: number;
}

export interface OcrResult {
  /** The original PDF with a fresh text layer. */
  pdf: Uint8Array;
  /** All page texts, separated by form feeds (like `ocrmypdf --sidecar`). */
  text: string;
  pages: { text: string; confidence: number }[];
  emptyPages: number;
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

  onProgress({ stage: 'opening', done: 0, total: 0 });
  const output = await openForEditing(bytes);
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js transfers the buffer to its worker
    wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
    iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    standardFontDataUrl: `${assets.pdfjsDataUrl}standard_fonts/`,
    cMapUrl: `${assets.pdfjsDataUrl}cmaps/`,
  });

  let workers: TesseractWorker[] = [];
  const terminateWorkers = () => Promise.allSettled(workers.map((w) => w.terminate()));
  // Terminating a Tesseract worker leaves its in-flight job unresolved, so every wait below
  // races against this promise to stop promptly on cancel.
  let rejectOnAbort: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });
  aborted.catch(() => {}); // only ever observed through Promise.race
  const onAbort = () => {
    rejectOnAbort(abortError());
    void terminateWorkers();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const unlessAborted = <T>(promise: Promise<T>) => Promise.race([promise, aborted]);

  const results: PageResult[] = [];
  let total = 0;
  try {
    const source = await loadingTask.promise;
    total = source.numPages;
    throwIfAborted();

    const languages = options.languages?.length ? options.languages : DEFAULT_LANGUAGES;
    onProgress({ stage: 'loading-languages', done: 0, total: languages.length });
    const models = await unlessAborted(
      loadModels(languages, assets.modelsUrl, (_, done, count) =>
        onProgress({ stage: 'loading-languages', done, total: count }),
      ),
    );

    onProgress({ stage: 'starting-engine', done: 0, total });
    const starting = startWorkers(
      Math.min(options.workers ?? defaultWorkerCount(), total),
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

    // Phase 1: recognition. Each worker pulls the next page until none are left.
    let next = 0;
    let done = 0;
    onProgress({ stage: 'recognizing', done, total });
    const work = async (worker: TesseractWorker) => {
      while (next < total) {
        throwIfAborted();
        const index = next++;
        const { image, dpi } = await unlessAborted(renderPage(source, index + 1, createCanvas));
        const recognition = await unlessAborted(recognize(worker, image, dpi));
        results[index] = { index, ...recognition };
        done++;
        onProgress({ stage: 'recognizing', done, total });
      }
    };
    await Promise.all(workers.map(work));
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await terminateWorkers();
    await loadingTask.destroy();
  }

  // Phase 2: assembly.
  const seenForms = new Set<string>();
  for (const [i, page] of results.entries()) {
    throwIfAborted();
    await graftLayer(output, page.index, page.layerPdf, seenForms);
    onProgress({ stage: 'assembling', done: i + 1, total });
  }

  onProgress({ stage: 'saving', done: total, total });
  const pdf = await output.save({ useObjectStreams: false });
  // Cancelled while saving: never hand back a result the user asked to discard.
  throwIfAborted();
  const pages = results.map(({ text, confidence }) => ({ text, confidence }));
  return {
    pdf,
    text: pages.map((p) => p.text).join('\f'),
    pages,
    emptyPages: pages.filter((p) => !p.text.trim()).length,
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
