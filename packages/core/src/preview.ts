// Looking at a PDF before converting it: page count, page images, and a few pages cut out to try OCR
// on. Opens the file the same way the pipeline does (open.ts), so what people see is what gets read.

import type { PDFPage } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { openForEditing, openForRendering, unreadable } from './open';
import { pageList } from './pages';
import type { OcrAssets } from './pipeline';
import { type CanvasFactory, renderPreview } from './render';
import { extractPages } from './sample';

export interface PdfPreview {
  readonly pageCount: number;
  /**
   * A JPEG of page `index` (0-based), `pixelWidth` pixels wide. Pages are drawn one at a time, in the
   * order asked for; a request whose `signal` aborts before its turn is skipped.
   */
  renderPage(index: number, pixelWidth: number, signal?: AbortSignal): Promise<Blob>;
  /** A new PDF holding only these pages (0-based), to try OCR on with `ocrPdf`. */
  extractPages(indices: readonly number[]): Promise<Uint8Array>;
  /** Release both copies of the file. Pending page images are rejected. */
  close(): Promise<void>;
}

export interface PreviewOptions {
  assets: OcrAssets;
  createCanvas: CanvasFactory;
  /** Stop opening: rejects with an AbortError and keeps nothing. */
  signal?: AbortSignal;
}

const abortError = () => new DOMException('Cancelled', 'AbortError');

/**
 * Open a PDF for previewing. Throws `OcrError` for encrypted or unreadable files, so a problem shows
 * before anyone waits for a conversion. Holds a pdf-lib and a pdf.js copy until `close()`.
 */
export async function openPreview(bytes: Uint8Array, options: PreviewOptions): Promise<PdfPreview> {
  const { assets, createCanvas, signal } = options;
  const editable = await openForEditing(bytes);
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
  // Drawing happens on the main thread; one page at a time keeps the page responsive.
  let turn: Promise<unknown> = Promise.resolve();

  return {
    pageCount: pages.length,
    renderPage(index, pixelWidth, signal) {
      const draw = async () => {
        if (closed || signal?.aborted) throw abortError();
        return renderPreview(doc, index + 1, Math.max(1, Math.round(pixelWidth)), createCanvas);
      };
      const result = turn.then(draw, draw);
      turn = result.catch(() => {});
      return result;
    },
    extractPages(indices) {
      if (closed) return Promise.reject(abortError());
      return extractPages(editable, pages, indices);
    },
    async close() {
      if (closed) return;
      closed = true;
      await loadingTask.destroy();
    },
  };
}
