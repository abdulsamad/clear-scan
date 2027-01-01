// Looking at a PDF before converting it: page count, page images and text, a few pages cut out to
// try OCR on, and the searchable PDF that trying them made, to show beside the original. Opens the
// file the same way the pipeline does (open.ts), so what people see is what gets read.

import type { PDFPage } from 'pdf-lib';
import { type PDFDocumentProxy, TextLayer } from 'pdfjs-dist';
import { openForEditing, openForRendering, unreadable } from './open';
import { pageList } from './pages';
import type { OcrAssets } from './pipeline';
import { type CanvasFactory, renderPreview } from './render';
import { extractPages } from './sample';
import { isSigned } from './unprotect';

/** A PDF's pages as images and as text, the way the original and a try's result are both shown. */
export interface PageViews {
  readonly pageCount: number;
  /**
   * A JPEG of page `index` (0-based), `pixelWidth` pixels wide or, for a very large one, as wide as
   * browsers can draw it. Pages are drawn one at a time, in the
   * order asked for (the original's and a result's pages share one turn); a request whose `signal`
   * aborts before its turn is skipped.
   */
  renderPage(index: number, pixelWidth: number, signal?: AbortSignal): Promise<Blob>;
  /**
   * Fill `container` with page `index`'s text as pdf.js's viewer shows it: transparent text over
   * each word, to select, copy and find. The layer is sized in CSS: one PDF point is
   * `--total-scale-factor` CSS pixels, so set that to (the page's shown width / `width`). Resolves
   * with the page's size in points, as shown (turned by its /Rotate). A page without text leaves
   * `container` empty.
   */
  renderTextLayer(index: number, container: HTMLElement, signal?: AbortSignal): Promise<PageSize>;
  /**
   * Page `index`'s text exactly as `renderTextLayer` puts it in the page, without laying it out: each
   * run of text in order, with a line break where pdf.js ends a line (the layer's `<br>`). To find
   * words on pages not on screen. Rejects with an AbortError if `signal` aborts first.
   */
  readText(index: number, signal?: AbortSignal): Promise<string>;
}

export interface PdfPreview extends PageViews {
  /** It holds a digital signature, which no new copy of it keeps valid (ADR 82). */
  readonly signed: boolean;
  /** A new PDF holding only these pages (0-based), to try OCR on with `ocrPdf`. */
  extractPages(indices: readonly number[]): Promise<Uint8Array>;
  /**
   * The searchable PDF that `ocrPdf` made from `extractPages`' PDF, to show beside the original.
   * Closed with the preview at the latest.
   */
  openResult(pdf: Uint8Array): Promise<SampleResult>;
  /** Release both copies of the file and any open result. Pending page images are rejected. */
  close(): Promise<void>;
}

export interface SampleResult extends PageViews {
  close(): Promise<void>;
}

export interface PageSize {
  width: number;
  height: number;
}

export interface PreviewOptions {
  assets: OcrAssets;
  createCanvas: CanvasFactory;
  /** Stop opening: rejects with an AbortError and keeps nothing. */
  signal?: AbortSignal;
  /**
   * The password of a file that needs one to open (ADR 53), held only while it is open. A sample cut
   * from it, and a try's result, need the same password.
   */
  password?: string | undefined;
}

const abortError = () => new DOMException('Cancelled', 'AbortError');

/**
 * Open a PDF for previewing. Throws `OcrError` for encrypted or unreadable files, so a problem shows
 * before anyone waits for a conversion. Holds a pdf-lib and a pdf.js copy until `close()`.
 */
export async function openPreview(bytes: Uint8Array, options: PreviewOptions): Promise<PdfPreview> {
  const { assets, createCanvas, signal, password } = options;
  const editable = await openForEditing(bytes, password);
  // pdf-lib's parse can't be interrupted, but a cancelled open never makes pdf.js's copy.
  if (signal?.aborted) throw abortError();
  const loadingTask = openForRendering(bytes.slice(), assets, editable, createCanvas);
  let doc: PDFDocumentProxy;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    await loadingTask.destroy();
    if (signal?.aborted) throw abortError();
    throw unreadable(error);
  }
  if (signal?.aborted) {
    await loadingTask.destroy();
    throw abortError();
  }
  // The same page list the pipeline converts (ADR 20): pdf.js's pages, each matched to pdf-lib's
  // copy. Throws for a file without pages, or one whose damaged page tree can't be matched up.
  let pages: PDFPage[];
  try {
    pages = await pageList(doc, editable);
  } catch (error) {
    await loadingTask.destroy();
    if (signal?.aborted) throw abortError();
    throw error;
  }
  if (signal?.aborted) {
    await loadingTask.destroy();
    throw abortError();
  }

  let closed = false;
  /** Closes each result that is open or opening: they close with the preview. */
  const results = new Set<() => Promise<void>>();
  // Drawing happens on the main thread; one page at a time keeps the page responsive.
  let turn: Promise<unknown> = Promise.resolve();
  const images = (source: PDFDocumentProxy, isClosed: () => boolean): PageViews['renderPage'] => {
    return (index, pixelWidth, signal) => {
      const draw = async () => {
        if (isClosed() || signal?.aborted) throw abortError();
        return renderPreview(source, index + 1, Math.max(1, Math.round(pixelWidth)), createCanvas);
      };
      const result = turn.then(draw, draw);
      turn = result.catch(() => {});
      return result;
    };
  };

  return {
    pageCount: pages.length,
    signed: isSigned(editable),
    renderPage: images(doc, () => closed),
    // The original's own text, as a reader shows it: often an old OCR layer, which is what a try is
    // compared against (ADR 42).
    renderTextLayer: (index, container, signal) =>
      closed ? Promise.reject(abortError()) : textLayer(doc, index, container, signal),
    readText: (index, signal) => (closed ? Promise.reject(abortError()) : pageText(doc, index, signal)),
    extractPages(indices) {
      if (closed) return Promise.reject(abortError());
      return extractPages(editable, pages, indices);
    },
    async openResult(pdf) {
      if (closed) throw abortError();
      // The original's pdf-lib copy decides whether pdf.js may use ImageBitmaps: the result holds a
      // subset of its images, so this is never less safe (at worst WebKit keeps a few more bitmaps).
      const task = openForRendering(pdf.slice(), assets, editable, createCanvas);
      let resultClosed = false;
      const close = async () => {
        if (resultClosed) return;
        resultClosed = true;
        results.delete(close);
        await task.destroy();
        // pdf.js keeps a measuring canvas per language in the page until told otherwise.
        TextLayer.cleanup();
      };
      results.add(close); // closing the preview while this opens closes it too
      let opened: PDFDocumentProxy;
      try {
        opened = await task.promise;
      } catch (error) {
        const aborted = resultClosed;
        await close();
        throw aborted ? abortError() : error;
      }
      if (resultClosed) throw abortError();
      const isClosed = () => resultClosed;
      return {
        pageCount: opened.numPages,
        renderPage: images(opened, isClosed),
        renderTextLayer: (index, container, signal) =>
          isClosed() ? Promise.reject(abortError()) : textLayer(opened, index, container, signal),
        readText: (index, signal) =>
          isClosed() ? Promise.reject(abortError()) : pageText(opened, index, signal),
        close,
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      await Promise.all([...results].map((close) => close()));
      await loadingTask.destroy();
      TextLayer.cleanup(); // the original's text layers measure with the same canvases
    },
  };
}

/**
 * The text a page's layer is made from, asked for as pdf.js's viewer asks for it: marked content kept
 * (artifacts aren't read out), text as written. textLayer and pageText share it, so the text found on
 * a page not on screen is the text its layer would hold.
 */
const TEXT_CONTENT = { includeMarkedContent: true, disableNormalization: true } as const;

/** pdf.js's TextLayer lays out at most this many runs of a page (MAX_TEXT_DIVS_TO_RENDER). */
const MAX_TEXT_RUNS = 100_000;

async function pageText(doc: PDFDocumentProxy, index: number, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw abortError();
  const page = await doc.getPage(index + 1);
  if (signal?.aborted) throw abortError();
  const { items } = await page.getTextContent(TEXT_CONTENT);
  if (signal?.aborted) throw abortError();
  // As TextLayer builds the page: a span with each run's text and a <br> after a run that ends a line.
  // Marked content only groups the spans and holds no text of its own.
  let text = '';
  let runs = 0;
  for (const item of items) {
    if (!('str' in item)) continue;
    if (runs++ > MAX_TEXT_RUNS) break;
    text += item.hasEOL ? `${item.str}\n` : item.str;
  }
  return text;
}

async function textLayer(
  doc: PDFDocumentProxy,
  index: number,
  container: HTMLElement,
  signal?: AbortSignal,
): Promise<PageSize> {
  if (signal?.aborted) throw abortError();
  const page = await doc.getPage(index + 1);
  if (signal?.aborted) throw abortError();
  // At scale 1 the layer's positions are in points; CSS (--total-scale-factor) scales it to the page
  // as shown, so it is laid out once and follows any later resize on its own.
  const viewport = page.getViewport({ scale: 1 });
  container.replaceChildren();
  const layer = new TextLayer({
    textContentSource: page.streamTextContent(TEXT_CONTENT),
    container,
    viewport,
  });
  const cancel = () => layer.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await layer.render();
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  // The layer's own size is the page's unturned size; a turned page's layer is turned in CSS.
  const { pageWidth, pageHeight } = viewport.rawDims as { pageWidth: number; pageHeight: number };
  return viewport.rotation % 180 === 0
    ? { width: pageWidth, height: pageHeight }
    : { width: pageHeight, height: pageWidth };
}
