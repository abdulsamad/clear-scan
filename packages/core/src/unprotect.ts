// A file's PDF without its password, as it is otherwise: nothing is read or converted (ADR 82).

import { PDFDict, type PDFDocument, PDFName } from 'pdf-lib';
import { removeUnreachableObjects, saveCompact } from './compact';
import { dropPassword } from './encryption';
import { openForEditing } from './open';

/**
 * The same PDF, opened with `password` and saved without it: anyone can open it, and its owner's
 * restrictions, which are part of the same protection, are gone too. Throws `OcrError` as `ocrPdf` does
 * when the password is missing or wrong. A file anyone can open keeps its protection (ADR 35).
 */
export async function removePassword(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  const doc = await openForEditing(bytes, password);
  dropPassword(doc);
  removeUnreachableObjects(doc); // the /Encrypt dictionary among them
  return saveCompact(doc);
}

const BYTE_RANGE = PDFName.of('ByteRange');
const VALUE = PDFName.of('V');

/**
 * Whether the document holds a digital signature: a dictionary with a /ByteRange (the bytes it signs),
 * of its own or as a form field's value. Any new copy of the file breaks it.
 */
export function isSigned(doc: PDFDocument): boolean {
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.has(BYTE_RANGE)) return true;
    const value = object.get(VALUE);
    if (value instanceof PDFDict && value.has(BYTE_RANGE)) return true;
  }
  return false;
}
