// Opening a PDF, shared by the pipeline and the preview so both read files the same way: pdf-lib for
// the editable copy (and the clearest errors), pdf.js for reading and drawing pages.

import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import type { OcrAssets } from './pipeline';
import { allowImageBitmaps, type CanvasFactory } from './render';

export class OcrError extends Error {
  constructor(
    message: string,
    readonly code: 'encrypted' | 'unreadable' | 'engine',
  ) {
    super(message);
    this.name = 'OcrError';
  }
}

/** pdf-lib opens the file first: it gives the clearest errors for encrypted or broken PDFs. */
export async function openForEditing(bytes: Uint8Array): Promise<PDFDocument> {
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
