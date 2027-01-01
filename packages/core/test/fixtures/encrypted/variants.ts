// Protected PDFs made from the ones qpdf made, for what make.ts doesn't make (ADR 82). User password
// "user". Used by the unit tests and the browser tests.
import { readFileSync } from 'node:fs';
import { PDFDict, PDFHexString, PDFName, PDFRawStream } from 'pdf-lib';
import { saveDocument } from '../../../src/compact';
import { encryptionOf } from '../../../src/encryption';
import { loadEditable } from '../../../src/xref';

const open = () =>
  loadEditable(new Uint8Array(readFileSync(new URL('user-aes-256.pdf', import.meta.url))), 'user');

/** One that holds a digital signature (not a valid one: only that it is there matters). */
export async function signedPdf(): Promise<Uint8Array> {
  const doc = await open();
  const signature = { Type: 'Sig', ByteRange: [0, 10, 20, 10], Contents: PDFHexString.of('00') };
  doc.context.register(doc.context.obj(signature));
  return saveDocument(doc, { useObjectStreams: false, addDefaultPage: false });
}

/** One with an attached file. `apart`: only that file is encrypted (/EFF), not the pages. */
export async function pdfWithAttachment(text: string, apart: boolean): Promise<Uint8Array> {
  const doc = await open();
  const { context } = doc;
  const data = new TextEncoder().encode(text);
  const ref = context.nextRef();
  const encryption = encryptionOf(doc);
  if (!encryption) throw new Error('fixture failed');
  const contents = apart ? await encryption.encrypt(data, ref, 'stream') : data;
  context.assign(ref, PDFRawStream.of(context.obj({ Type: 'EmbeddedFile' }), contents));
  const file = context.register(context.obj({ Type: 'Filespec', F: 'note.txt', EF: { F: ref } }));
  doc.catalog.set(
    PDFName.of('Names'),
    context.obj({ EmbeddedFiles: { Names: [PDFHexString.fromText('note.txt'), file] } }),
  );
  if (!apart) return saveDocument(doc, { useObjectStreams: false, addDefaultPage: false });
  const dict = context.lookup(context.trailerInfo.Encrypt, PDFDict);
  dict.set(PDFName.of('StmF'), PDFName.of('Identity'));
  dict.set(PDFName.of('StrF'), PDFName.of('Identity'));
  dict.set(PDFName.of('EFF'), PDFName.of('StdCF'));
  return doc.save({ useObjectStreams: false }); // everything else as it is: not encrypted
}
