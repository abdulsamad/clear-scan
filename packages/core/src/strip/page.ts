import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFPageLeaf,
  PDFRawStream,
} from 'pdf-lib';
import { concat, stripInvisibleTextOps } from './tokenizer';

/**
 * Removes the old invisible OCR text from a page's content streams and from the Form XObjects
 * it uses. `seenForms` (shared across pages) makes sure a form used on many pages is cleaned once.
 */
export function stripInvisibleText(doc: PDFDocument, page: PDFPageLeaf, seenForms: Set<string>): void {
  const contents = doc.context.lookup(page.get(PDFName.of('Contents')));
  const streams: unknown[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)));
  } else if (contents) {
    streams.push(contents);
  }
  if (streams.length) {
    const cleaned = stripInvisibleTextOps(concat(streams.map(decodeStream), 10));
    if (cleaned) page.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(cleaned)));
  }

  const resources = page.Resources();
  const xobjects = resources && doc.context.lookup(resources.get(PDFName.of('XObject')));
  if (!(xobjects instanceof PDFDict)) return;
  for (const [, ref] of xobjects.entries()) {
    const key = ref.toString();
    if (seenForms.has(key)) continue;
    seenForms.add(key);
    const xobject = doc.context.lookup(ref);
    if (!(xobject instanceof PDFRawStream)) continue;
    if (xobject.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') continue;
    const cleaned = stripInvisibleTextOps(decodeStream(xobject));
    if (!cleaned) continue;
    const replacement = doc.context.flateStream(cleaned);
    for (const [k, v] of xobject.dict.entries()) {
      if (!['/Filter', '/DecodeParms', '/Length'].includes(k.toString())) replacement.dict.set(k, v);
    }
    doc.context.assign(ref as Parameters<typeof doc.context.assign>[0], replacement);
  }
}

function decodeStream(stream: unknown): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  if (stream && typeof (stream as { getContents?: unknown }).getContents === 'function') {
    return (stream as { getContents(): Uint8Array }).getContents();
  }
  return new Uint8Array();
}
