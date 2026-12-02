// PDFs protected only by an owner password (ADR 35), made by qpdf: fixtures/encrypted/make.ts.
import { readFileSync } from 'node:fs';
import { PDFArray, PDFName, PDFRef } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { saveCompact } from '../src/compact';
import { encryptionOf } from '../src/encryption';
import { OcrError, openForEditing } from '../src/open';
import { pageList } from '../src/pages';
import { extractPages } from '../src/sample';
import { decodeStream } from '../src/strip/page';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/encrypted/${name}.pdf`, import.meta.url)));

/** What pdf.js reads from a PDF (opened as any viewer would, with no password): text and its title. */
async function pdfjs(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const content = await (await doc.getPage(1)).getTextContent();
  const { info } = await doc.getMetadata();
  const permissions = await doc.getPermissions();
  await task.destroy();
  return {
    text: content.items.map((item) => ('str' in item ? item.str : '')).join(''),
    title: (info as { Title?: string }).Title,
    permissions,
  };
}

const OPENABLE = ['rc4-40', 'rc4-128', 'aes-128', 'aes-256'];

/**
 * `input` with objects appended, as an incremental update writes them (without the xref section, which
 * pdf-lib doesn't read: it reads a file front to back, and the copy of an object read last is kept).
 */
const update = (input: Uint8Array, ...parts: (string | Uint8Array)[]) => {
  const bytes = parts.map((part) => (typeof part === 'string' ? new TextEncoder().encode(part) : part));
  const out = new Uint8Array(input.length + bytes.reduce((n, b) => n + b.length, 0));
  out.set(input);
  let at = input.length;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
};
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** The decoded content of a document's first page. */
const pageContent = (doc: Awaited<ReturnType<typeof openForEditing>>) => {
  const contents = doc.context.lookup(doc.getPage(0).node.get(PDFName.of('Contents')));
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  return streams
    .map((s) => new TextDecoder('latin1').decode(decodeStream(doc.context.lookup(s)) ?? undefined))
    .join('\n');
};

describe('files protected only by an owner password (ADR 35)', () => {
  it.each(OPENABLE)('opens %s decrypted: its strings and streams read', async (name) => {
    const doc = await openForEditing(fixture(name));
    expect(encryptionOf(doc)).toBeDefined();
    expect(doc.getTitle()).toBe('Secret title');
    expect(pageContent(doc)).toMatch(/Tj/);
  });

  it('decrypts an object that an update writes again outside the object stream it was in', async () => {
    const input = fixture('aes-128');
    const encryption = encryptionOf(await openForEditing(input));
    // Object 4, the document information with the title, is in an object stream.
    const title = await encryption!.encrypt(new TextEncoder().encode('New title'), PDFRef.of(4), 'string');
    const doc = await openForEditing(update(input, `\n4 0 obj\n<< /Title <${hex(title)}> >>\nendobj\n`));
    expect(doc.getTitle()).toBe('New title');
    expect((await pdfjs(await saveCompact(doc))).title).toBe('New title');
  });

  it('reads an encrypted stream to its /Length when that is a reference, though its data ends in a CR', async () => {
    const input = fixture('aes-128');
    const encryption = encryptionOf(await openForEditing(input));
    // The page's content (object 7), written again by an update with its length in object 10. AES
    // starts from a random vector: encrypt until the data ends in a CR, which before "\nendstream"
    // looks like the CR of a CRLF.
    const content = new TextEncoder().encode('BT /Helvetica-7098480789 12 Tf 72 700 Td (Updated) Tj ET');
    let data: Uint8Array = new Uint8Array();
    for (let tries = 0; data.at(-1) !== 0x0d && tries < 10_000; tries++) {
      data = await encryption!.encrypt(content, PDFRef.of(7), 'stream');
    }
    expect(data.at(-1)).toBe(0x0d);
    const doc = await openForEditing(
      update(
        input,
        '\n7 0 obj\n<< /Length 10 0 R >>\nstream\n',
        data,
        `\nendstream\nendobj\n10 0 obj\n${data.length}\nendobj\n`,
      ),
    );
    expect(pageContent(doc)).toContain('(Updated) Tj ET');
    expect((await pdfjs(await saveCompact(doc))).text).toBe('Updated');
  });

  it.each(OPENABLE)('saves %s protected the same way, readable by any viewer', async (name) => {
    const input = fixture(name);
    const saved = await saveCompact(await openForEditing(input));
    expect(new TextDecoder('latin1').decode(saved)).toContain('/Encrypt');
    const [before, after] = [await pdfjs(input), await pdfjs(saved)];
    expect(after).toEqual(before);
    expect(after.text).toBe('Protected');
    // ClearScan reopens it too, with the same protection.
    const reopened = await openForEditing(saved);
    expect(reopened.getTitle()).toBe('Secret title');
    expect(encryptionOf(reopened)).toBeDefined();
  });

  it('cuts a protected sample from a protected file', async () => {
    const input = fixture('aes-256');
    const editable = await openForEditing(input);
    const task = getDocument({ data: input.slice(), verbosity: 0 });
    const pages = await pageList(await task.promise, editable);
    await task.destroy();
    const sample = await extractPages(editable, pages, [0]);
    expect(new TextDecoder('latin1').decode(sample)).toContain('/Encrypt');
    expect((await pdfjs(sample)).text).toBe('Protected');
    expect(encryptionOf(await openForEditing(sample))).toBeDefined();
  });

  it.each([
    ['no-modify', /doesn't allow changing it or copying its text/],
    ['no-extract', /doesn't allow changing it or copying its text/],
    ['user-password', /password-protected or encrypted/],
  ])('refuses %s with a plain message', async (name, message) => {
    const error = await openForEditing(fixture(name)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect((error as OcrError).code).toBe('encrypted');
    expect((error as OcrError).message).toMatch(message);
  });
});
