// Size clean-up run once, after assembly and before saving.
import { PDFArray, PDFDict, type PDFDocument, PDFName, type PDFObject, PDFRef, PDFStream } from 'pdf-lib';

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
