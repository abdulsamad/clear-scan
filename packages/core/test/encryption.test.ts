// Protected PDFs made by qpdf (fixtures/encrypted/make.ts): ones that open without a password (ADR 35)
// and ones that need one (ADR 53).
import { readFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { saveCompact } from '../src/compact';
import { encryptionOf } from '../src/encryption';
import { OcrError, openForEditing } from '../src/open';
import { pageList } from '../src/pages';
import { extractPages } from '../src/sample';
import { decodeStream } from '../src/strip/page';
import { isSigned, removePassword } from '../src/unprotect';
import { pdfWithAttachment, signedPdf } from './fixtures/encrypted/variants';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/encrypted/${name}.pdf`, import.meta.url)));

/** What pdf.js reads from a PDF (opened as any viewer would, with `password` if given): text and its title. */
async function pdfjs(bytes: Uint8Array, password?: string) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0, password });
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

  it.each(['no-modify', 'no-extract'])('refuses %s with a plain message', async (name) => {
    const error = await openForEditing(fixture(name)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect((error as OcrError).code).toBe('encrypted');
    expect((error as OcrError).message).toMatch(/doesn't allow changing it or copying its text/);
  });
});

/** Why `openForEditing` didn't open a file: its OcrError. */
const refusal = (bytes: Uint8Array, password?: string) =>
  openForEditing(bytes, password).then(
    () => expect.unreachable('opened'),
    (error: unknown) => {
      expect(error).toBeInstanceOf(OcrError);
      return error as OcrError;
    },
  );

// User password "user", owner password "owner", one file for each revision (2 to 6).
const NEED_PASSWORD = ['user-rc4-40', 'user-rc4-128', 'user-aes-128', 'user-aes-256-r5', 'user-aes-256'];

describe('files that need a password to open (ADR 53)', () => {
  it.each(NEED_PASSWORD)("asks for %s's password, and says when one is wrong", async (name) => {
    const input = fixture(name);
    const missing = await refusal(input);
    expect([missing.code, missing.message]).toEqual(['password', 'This PDF needs a password to open.']);
    const wrong = await refusal(input, 'User');
    expect([wrong.code, wrong.message]).toEqual(['wrong-password', "That password doesn't open this PDF."]);
    // Nothing of the password reaches the message, or what the console shows of it.
    expect(`${wrong.message} ${String(wrong.cause)}`).not.toContain('User');
  });

  it.each(NEED_PASSWORD.flatMap((name) => [[name, 'user'] as const, [name, 'owner'] as const]))(
    'opens %s with its %s password, and pdf.js opens it the same way',
    async (name, password) => {
      const input = fixture(name);
      const doc = await openForEditing(input, password);
      expect(doc.getTitle()).toBe('Secret title');
      expect(pageContent(doc)).toMatch(/Tj/);
      expect(encryptionOf(doc)?.password).toBe(password);
      expect((await pdfjs(input, password)).text).toBe('Protected');
    },
  );

  it.each(NEED_PASSWORD)('saves %s with the same password, which pdf.js and ClearScan need', async (name) => {
    const input = fixture(name);
    const saved = await saveCompact(await openForEditing(input, 'user'));
    expect(await pdfjs(saved, 'user')).toEqual(await pdfjs(input, 'user'));
    expect((await pdfjs(saved, 'owner')).text).toBe('Protected');
    await expect(pdfjs(saved)).rejects.toThrow(/password/i);
    expect((await refusal(saved)).code).toBe('password');
    expect((await openForEditing(saved, 'user')).getTitle()).toBe('Secret title');
  });

  it.each([
    ['user-accented-rc4-128', 'pässwörd'],
    ['user-accented-aes-256', 'pässwörd'],
    // Revision 6 prepares a password with SASLprep, so "ä" typed as "a" and a combining mark opens it too.
    ['user-accented-aes-256', 'pa\u0308sswo\u0308rd'],
  ])('opens %s with a password beyond ASCII, as pdf.js does', async (name, password) => {
    const input = fixture(name);
    const doc = await openForEditing(input, password);
    expect(doc.getTitle()).toBe('Secret title');
    expect((await pdfjs(input, password)).text).toBe('Protected');
    const saved = await saveCompact(doc);
    expect((await openForEditing(saved, password)).getTitle()).toBe('Secret title');
  });

  it('opens a revision 3 file whose password PDFDocEncoding places apart from Latin-1', async () => {
    // "€uro–ł": qpdf stores A0 75 72 6F 85 9B. pdf.js, given the bytes that opened it, opens it too.
    const input = fixture('user-euro-rc4-128');
    const doc = await openForEditing(input, '€uro–ł');
    expect(doc.getTitle()).toBe('Secret title');
    expect((await pdfjs(input, encryptionOf(doc)?.password)).text).toBe('Protected');
    const saved = await saveCompact(doc);
    expect((await openForEditing(saved, '€uro–ł')).getTitle()).toBe('Secret title');
    expect((await refusal(input, '\u00a0uro-l')).code).toBe('wrong-password');
  });

  it.each([
    ['rc4-128', undefined],
    ['user-rc4-128', 'user'],
  ])('opens %s with a /U of only the 16 bytes compared, as pdf.js does', async (name, password) => {
    const doc = await PDFDocument.load(fixture(name), { ignoreEncryption: true, updateMetadata: false });
    const dict = doc.context.lookup(doc.context.trailerInfo.Encrypt) as PDFDict;
    const user = (dict.lookup(PDFName.of('U')) as PDFHexString).asBytes().subarray(0, 16);
    dict.set(
      PDFName.of('U'),
      PDFHexString.of(Array.from(user, (b) => b.toString(16).padStart(2, '0')).join('')),
    );
    const input = await doc.save({ useObjectStreams: false });
    expect((await openForEditing(input, password)).getTitle()).toBe('Secret title');
    expect((await pdfjs(input, password)).text).toBe('Protected');
  });

  it('converts a file whose owner forbids changes and copying once it is opened with its password, and keeps the restriction', async () => {
    const input = fixture('user-no-changes');
    const doc = await openForEditing(input, 'user');
    expect(encryptionOf(doc)?.allowsChanges).toBe(false);
    const saved = await saveCompact(doc);
    const [before, after] = [await pdfjs(input, 'user'), await pdfjs(saved, 'user')];
    expect(after).toEqual(before);
    expect(after.permissions).not.toBeNull();
  });

  it('cuts a sample that needs the same password', async () => {
    const input = fixture('user-aes-128');
    const editable = await openForEditing(input, 'user');
    const task = getDocument({ data: input.slice(), verbosity: 0, password: 'user' });
    const pages = await pageList(await task.promise, editable);
    await task.destroy();
    const sample = await extractPages(editable, pages, [0]);
    expect((await pdfjs(sample, 'user')).text).toBe('Protected');
    expect((await refusal(sample)).code).toBe('password');
  });

  it('opens a file anyone can open without its password, even when one is given', async () => {
    const doc = await openForEditing(fixture('aes-256'), 'owner');
    expect(encryptionOf(doc)).toBeDefined();
    expect(encryptionOf(doc)?.password).toBeUndefined();
    // So its owner's restrictions still hold (ADR 35).
    expect((await refusal(fixture('no-modify'), 'owner')).code).toBe('encrypted');
  });
});

describe('saving a file without its password (ADR 82)', () => {
  it.each([
    ...NEED_PASSWORD.flatMap((name) => [[name, 'user'] as const, [name, 'owner'] as const]),
    ['user-accented-rc4-128', 'pässwörd'] as const,
    ['user-accented-aes-256', 'pässwörd'] as const,
    ['user-euro-rc4-128', '€uro–ł'] as const,
  ])('removes the password of %s, opened with "%s"', async (name, password) => {
    const saved = await removePassword(fixture(name), password);
    expect(new TextDecoder('latin1').decode(saved)).not.toContain('/Encrypt');
    // Any viewer opens it with no password, and it reads the same.
    expect(await pdfjs(saved)).toEqual({ text: 'Protected', title: 'Secret title', permissions: null });
    const reopened = await openForEditing(saved);
    expect(encryptionOf(reopened)).toBeUndefined();
    expect(pageContent(reopened)).toMatch(/Tj/);
    // The app still passes the password it holds when it shows the result: it does no harm.
    expect((await pdfjs(saved, password)).text).toBe('Protected');
  });

  it("removes the owner's restrictions with it", async () => {
    const input = fixture('user-no-changes');
    expect((await pdfjs(input, 'user')).permissions).not.toBeNull();
    expect((await pdfjs(await removePassword(input, 'user'))).permissions).toBeNull();
  });

  it.each([
    ['', 'password'],
    ['wrong', 'wrong-password'],
  ])('needs the right password, not "%s"', async (password, code) => {
    const error = await removePassword(fixture('user-aes-256'), password).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'OcrError', code });
  });

  it('leaves the protection of a file anyone can open as it is (ADR 35)', async () => {
    const saved = await removePassword(fixture('aes-256'), 'owner');
    expect(new TextDecoder('latin1').decode(saved)).toContain('/Encrypt');
    const error = await removePassword(fixture('no-modify'), 'owner').catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'OcrError', code: 'encrypted' });
  });

  it('knows a file with a digital signature', async () => {
    expect(isSigned(await openForEditing(fixture('user-aes-256'), 'user'))).toBe(false);
    expect(isSigned(await openForEditing(await signedPdf(), 'user'))).toBe(true);
    const signature = { Type: 'Sig', ByteRange: [0, 10, 20, 10], Contents: PDFHexString.of('00') };
    for (const inField of [false, true]) {
      const doc = await PDFDocument.create();
      doc.context.register(doc.context.obj(inField ? { FT: 'Sig', V: signature } : signature));
      expect(isSigned(doc)).toBe(true);
    }
    const empty = await PDFDocument.create();
    empty.context.register(empty.context.obj({ FT: 'Sig' })); // a field nobody has signed
    expect(isSigned(empty)).toBe(false);
  });

  /** The attached file, as pdf.js reads it. */
  const attachment = async (bytes: Uint8Array, password?: string) => {
    const task = getDocument({ data: bytes.slice(), verbosity: 0, password });
    const doc = await task.promise;
    const [id] = [...((await doc.getAttachments()) ?? new Map<string, unknown>()).keys()];
    const content = (await doc.getAttachmentContent(id as string)) as Uint8Array;
    await task.destroy();
    return new TextDecoder().decode(content);
  };

  it('keeps an attached file readable', async () => {
    const input = await pdfWithAttachment('The attached note.', false);
    expect(await attachment(await removePassword(input, 'user'))).toBe('The attached note.');
  });

  it('refuses a file whose attachments are encrypted apart: they could never be read again', async () => {
    const input = await pdfWithAttachment('The attached note.', true);
    const error = await removePassword(input, 'user').catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'OcrError', code: 'encrypted' });
    expect((error as OcrError).message).toMatch(/attached files are locked separately/);
    // With its password kept it still saves as before.
    const doc = await openForEditing(input, 'user');
    expect(encryptionOf(doc)?.attachmentsApart).toBe(true);
    expect((await pdfjs(await saveCompact(doc), 'user')).text).toBe('Protected');
  });
});
