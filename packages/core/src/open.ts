// Opening a PDF, shared by the pipeline and the preview so both read files the same way: pdf-lib for
// the editable copy (and the clearest errors), pdf.js for reading and drawing pages.

import type { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import type { OcrAssets } from './pipeline';
import { ProtectedPdfError } from './encryption';
import { allowImageBitmaps, type CanvasFactory } from './render';
import { loadEditable } from './xref';

/**
 * A failure written for the person using the app: its `message` is plain English that says what
 * happened and what they can do, and the web app shows it as is. Every other error is internal: the
 * app logs it and shows its own general message instead, so library and parser messages never reach
 * people. Put the underlying error in `cause`, for the console.
 */
export class OcrError extends Error {
  constructor(
    message: string,
    readonly code: 'encrypted' | 'unreadable' | 'engine',
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'OcrError';
  }
}

/** A file neither pdf-lib nor pdf.js can read (truncated, damaged, or not a PDF inside). */
export const unreadable = (cause: unknown): OcrError =>
  new OcrError(
    "This PDF can't be read: the file is damaged or isn't really a PDF. If it opens in a PDF reader, save a new copy from there and try that.",
    'unreadable',
    { cause },
  );

/**
 * pdf-lib opens the file first: it gives the clearest errors for encrypted or broken PDFs. Objects
 * defined more than once resolve the way pdf.js resolves them (see loadEditable, ADR 19). A file
 * protected only by an owner password opens decrypted, unless its owner forbids changing it or copying
 * its text (ADR 35).
 */
export async function openForEditing(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await loadEditable(bytes);
  } catch (error) {
    if (error instanceof ProtectedPdfError && error.reason === 'permissions') {
      throw new OcrError(
        "This PDF's owner doesn't allow changing it or copying its text, which making it searchable needs.",
        'encrypted',
        { cause: error },
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ProtectedPdfError || /encrypted/i.test(message)) {
      throw new OcrError(
        'This PDF is password-protected or encrypted. Remove the protection and try again.',
        'encrypted',
        { cause: error },
      );
    }
    throw unreadable(error);
  }
}

/**
 * pdf.js's copy of the file, for reading and drawing pages. `bytes` is transferred to pdf.js's
 * worker, so pass a copy. `editable` (the same file, from openForEditing) decides whether pdf.js may
 * use ImageBitmaps (see allowImageBitmaps).
 */
export function openForRendering(
  bytes: Uint8Array,
  assets: OcrAssets,
  editable: PDFDocument,
  createCanvas: CanvasFactory,
): ReturnType<typeof pdfjs.getDocument> {
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
  return pdfjs.getDocument({
    data: bytes,
    wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
    iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    standardFontDataUrl: `${assets.pdfjsDataUrl}standard_fonts/`,
    cMapUrl: `${assets.pdfjsDataUrl}cmaps/`,
    // Not in WebKit, which keeps the ImageBitmaps pdf.js makes alive (see allowImageBitmaps).
    isOffscreenCanvasSupported: allowImageBitmaps(editable, createCanvas),
  });
}
