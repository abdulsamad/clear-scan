import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFPageLeaf,
  PDFRawStream,
  type PDFRef,
} from 'pdf-lib';
import { concat, stripInvisibleText } from './tokenizer';

/** Per-document memory of Form XObjects already cleaned (forms are often shared by many pages). */
export type FormMemo = Map<string, { borrowsPageResources: boolean }>;

const FONT = PDFName.of('Font');
const RESOURCES = PDFName.of('Resources');

/**
 * Removes the old invisible OCR text from a page's content streams and from the Form XObjects it
 * draws, then drops font resources nothing uses any more. Visible content is never touched.
 */
export function cleanPage(doc: PDFDocument, page: PDFPageLeaf, forms: FormMemo): void {
  const contents = doc.context.lookup(page.get(PDFName.of('Contents')));
  const streams: unknown[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)));
  } else if (contents) {
    streams.push(contents);
  }
  let pageTextRemains = false;
  if (streams.length) {
    const result = stripInvisibleText(concat(streams.map(decodeStream), 10));
    pageTextRemains = result.textRemains;
    if (result.bytes) {
      page.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(result.bytes)));
    }
  }

  const resources = page.Resources();
  let formBorrowsResources = false;
  const xobjects = resources && doc.context.lookup(resources.get(PDFName.of('XObject')));
  if (xobjects instanceof PDFDict) {
    for (const [, ref] of xobjects.entries()) {
      const key = ref.toString();
      let memo = forms.get(key);
      if (!memo) {
        memo = cleanForm(doc, ref as PDFRef);
        forms.set(key, memo);
      }
      formBorrowsResources ||= memo.borrowsPageResources;
    }
  }

  // No text left on the page, and no form that might borrow the page's fonts: the old OCR fonts
  // are dead weight. Give the page its own resource dictionary (it may be shared) without them.
  if (resources && !pageTextRemains && !formBorrowsResources && resources.has(FONT)) {
    page.set(RESOURCES, withoutFonts(doc, resources));
  }
}

function cleanForm(doc: PDFDocument, ref: PDFRef): { borrowsPageResources: boolean } {
  const xobject = doc.context.lookup(ref);
  if (!(xobject instanceof PDFRawStream) || xobject.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') {
    return { borrowsPageResources: false };
  }
  const result = stripInvisibleText(decodeStream(xobject));
  const ownResources = doc.context.lookup(xobject.dict.get(RESOURCES));
  const borrowsPageResources = !(ownResources instanceof PDFDict) && result.textRemains;
  if (!result.bytes) return { borrowsPageResources };

  const replacement = doc.context.flateStream(result.bytes);
  for (const [k, v] of xobject.dict.entries()) {
    if (!['/Filter', '/DecodeParms', '/Length'].includes(k.toString())) replacement.dict.set(k, v);
  }
  if (ownResources instanceof PDFDict && !result.textRemains && ownResources.has(FONT)) {
    replacement.dict.set(RESOURCES, withoutFonts(doc, ownResources));
  }
  doc.context.assign(ref, replacement);
  return { borrowsPageResources };
}

function withoutFonts(doc: PDFDocument, resources: PDFDict): PDFDict {
  const copy = resources.clone(doc.context);
  copy.delete(FONT);
  return copy;
}

export function decodeStream(stream: unknown): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (stream && typeof (stream as { getContents?: unknown }).getContents === 'function') {
    return (stream as { getContents(): Uint8Array }).getContents();
  }
  return new Uint8Array();
}
