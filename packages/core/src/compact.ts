// Size clean-up run once, after assembly and before saving.
import {
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFObject,
  PDFRef,
  PDFStream,
  type SaveOptions,
} from 'pdf-lib';
import { encryptionOf, encryptObjects } from './encryption';
import { decodeStream } from './strip/page';

/** FNV-1a over bytes, as a hex string: cheap and plenty for spotting identical small streams. */
function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/** A structural fingerprint of an object and everything it references (streams by content). */
function fingerprint(doc: PDFDocument, object: PDFObject | undefined, depth = 0): string {
  if (depth > 12 || object === undefined) return '?';
  if (object instanceof PDFRef) return fingerprint(doc, doc.context.lookup(object), depth + 1);
  if (object instanceof PDFStream) {
    return `S(${fingerprint(doc, object.dict, depth + 1)}:${fnv1a(object.getContents())}:${object.getContentsSize()})`;
  }
  if (object instanceof PDFDict) {
    const entries = object
      .entries()
      .filter(([key]) => key.toString() !== '/Length')
      .map(([key, value]) => `${key.toString()}=${fingerprint(doc, value, depth + 1)}`)
      .sort();
    return `D{${entries.join(',')}}`;
  }
  if (object instanceof PDFArray) {
    return `A[${object
      .asArray()
      .map((v) => fingerprint(doc, v, depth + 1))
      .join(',')}]`;
  }
  return object.toString();
}

/**
 * Every Tesseract text layer embeds its own copy of the same glyph-less font. Point all of them at
 * one copy; the unused copies are then dropped by `removeUnreachableObjects`.
 */
export function shareIdenticalFonts(doc: PDFDocument, layerForms: readonly PDFRef[]): void {
  const canonical = new Map<string, PDFRef>();
  for (const formRef of layerForms) {
    const form = doc.context.lookup(formRef);
    if (!(form instanceof PDFStream)) continue;
    const resources = doc.context.lookup(form.dict.get(PDFName.of('Resources')));
    if (!(resources instanceof PDFDict)) continue;
    const fonts = doc.context.lookup(resources.get(PDFName.of('Font')));
    if (!(fonts instanceof PDFDict)) continue;
    for (const [name, value] of fonts.entries()) {
      if (!(value instanceof PDFRef)) continue;
      const key = fingerprint(doc, value);
      const first = canonical.get(key);
      if (first) fonts.set(name, first);
      else canonical.set(key, value);
    }
  }
}

/** Delete every indirect object that nothing reachable from the document trailer refers to. */
export function removeUnreachableObjects(doc: PDFDocument): number {
  const reachable = new Set<string>();
  const stack: PDFObject[] = [];
  const { Root, Info, Encrypt } = doc.context.trailerInfo;
  for (const entry of [Root, Info, Encrypt]) if (entry) stack.push(entry);
  while (stack.length) {
    const object = stack.pop() as PDFObject;
    if (object instanceof PDFRef) {
      const key = object.toString();
      if (reachable.has(key)) continue;
      reachable.add(key);
      const target = doc.context.lookup(object);
      if (target) stack.push(target);
    } else if (object instanceof PDFStream) {
      stack.push(object.dict);
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) stack.push(value);
    } else if (object instanceof PDFArray) {
      stack.push(...object.asArray());
    }
  }
  let removed = 0;
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) {
      doc.context.delete(ref);
      removed++;
    }
  }
  return removed;
}

/**
 * Serialise the finished document with object streams: the many small dictionaries (pages, fonts,
 * annotations) and the cross-reference table go into compressed streams, as in most PDFs written
 * since PDF 1.5. Without them a born-digital file that used them comes out about twice its size,
 * even with every page kept as is. A file that declares PDF/A-1 is saved without them, as that
 * standard forbids them (ADR 24).
 *
 * No addDefaultPage: it counts the pages with pdf-lib's own page-tree walk, which overflows the stack
 * on a looping tree, and a file without pages never gets this far (pageList refuses it, ADR 20).
 */
export async function saveCompact(
  doc: PDFDocument,
  objectStreams = !declaresPdfA1(doc),
): Promise<Uint8Array> {
  return saveDocument(doc, { useObjectStreams: objectStreams, addDefaultPage: false });
}

/**
 * `doc.save(options)`, encrypted again the way it was opened when it was protected (ADR 35): the same
 * key, /Encrypt dictionary and file ID, so the owner password and permissions stay. Its strings are then
 * encrypted one by one, which object streams can't hold (they would be encrypted twice), so it is saved
 * without them. The document is left encrypted: save it once.
 */
export async function saveDocument(doc: PDFDocument, options: SaveOptions): Promise<Uint8Array> {
  const encryption = encryptionOf(doc);
  if (!encryption) return doc.save(options);
  await encryptObjects(doc, encryption);
  return doc.save({ ...options, useObjectStreams: false });
}

const PDFA_ID_NAMESPACE = 'http://www.aiim.org/pdfa/ns/id/';

/**
 * Whether the document's XMP metadata (the catalog's /Metadata) declares PDF/A part 1, as
 * `pdfaid:part="1"` or `<pdfaid:part>1</pdfaid:part>`, under whatever prefix the PDF/A
 * identification namespace is bound to. Parts 2 and 3 allow object streams.
 */
export function declaresPdfA1(doc: PDFDocument): boolean {
  let xmp: string;
  try {
    const metadata = doc.context.lookup(doc.catalog.get(PDFName.of('Metadata')));
    if (!(metadata instanceof PDFStream)) return false;
    const bytes = decodeStream(metadata);
    if (!bytes) return false; // a filter we can't undo: unreadable metadata declares nothing
    xmp = new TextDecoder('latin1').decode(bytes);
  } catch {
    return false; // unreadable metadata declares nothing
  }
  const prefixes = new Set(['pdfaid']);
  for (const [, prefix, uri] of xmp.matchAll(/xmlns:([\w.-]+)\s*=\s*["']([^"']*)["']/g)) {
    if (uri === PDFA_ID_NAMESPACE && prefix) prefixes.add(prefix);
  }
  for (const prefix of prefixes) {
    const p = prefix.replace(/\./g, '\\.');
    const attribute = new RegExp(`\\b${p}:part\\s*=\\s*["']\\s*1\\s*["']`);
    const element = new RegExp(`<${p}:part(\\s[^>]*)?>\\s*1\\s*</${p}:part>`);
    if (attribute.test(xmp) || element.test(xmp)) return true;
  }
  return false;
}
