// Protected PDFs. Most open with an empty user password, and only their owner password restricts what
// can be done (ADR 35); others need a password to open, which the person types in (ADR 53). ClearScan
// reads and edits them decrypted, and saves the output encrypted again with the same key, /Encrypt
// dictionary and file ID: both passwords and the permissions stay as they were. pdf-lib can't decrypt,
// so this implements PDF's standard security handler (ISO 32000-2, 7.6.4): RC4 and AES, revisions 2-6.
// Only when asked is a file that was opened with its password saved without one (ADR 82).

import {
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  type PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  type PDFContext,
} from 'pdf-lib';
import {
  aesDecrypt,
  aesDecryptBlocks,
  aesEncrypt,
  aesEncryptBlocks,
  concatBytes,
  md5,
  rc4,
  sha,
} from './crypto';

/** Why a protected file is not opened. */
export class ProtectedPdfError extends Error {
  constructor(
    /** password: it needs one to open; incorrect: the password given doesn't open it; permissions: its
     * owner forbids changes or copying text; unsupported: a security handler or option this doesn't
     * implement. */
    readonly reason: 'password' | 'incorrect' | 'permissions' | 'unsupported',
  ) {
    super(`Protected PDF: ${reason}`);
    this.name = 'ProtectedPdfError';
  }
}

/** What a password is padded with to 32 bytes (7.6.4.3.2, step a): the empty password, padded. */
const PADDING = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e,
  0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const SALT = Uint8Array.from([0x73, 0x41, 0x6c, 0x54]); // "sAlT", for AES object keys

type Method = 'rc4' | 'aes' | 'none';

const TYPE = PDFName.of('Type');

/** A document's encryption: its file key, how strings and streams are encrypted, and what is allowed. */
export class Encryption {
  constructor(
    private readonly key: Uint8Array,
    private readonly revision: number,
    private readonly strings: Method,
    private readonly streams: Method,
    readonly encryptMetadata: boolean,
    /** /P: the permission bits, as a signed 32-bit number. */
    readonly permissions: number,
    /**
     * For a file that opens only with a password: that password as pdf.js is to be given it, to open
     * the file (and what is made from it) too. Undefined for a file anyone can open.
     */
    readonly password?: string,
    /**
     * Attached files are encrypted another way than the rest (/EFF), which this doesn't decrypt: they
     * can only be read while the /Encrypt dictionary is there (ADR 82).
     */
    readonly attachmentsApart = false,
  ) {}

  /** Changing the document (bit 4) and copying its text (bit 5) are both allowed. */
  get allowsChanges(): boolean {
    return (this.permissions & 0b11000) === 0b11000;
  }

  async decrypt(data: Uint8Array, ref: PDFRef, kind: 'string' | 'stream'): Promise<Uint8Array> {
    const method = kind === 'string' ? this.strings : this.streams;
    if (method === 'none') return data;
    const key = this.objectKey(ref, method);
    return method === 'rc4' ? rc4(key, data) : aesDecrypt(key, data);
  }

  async encrypt(data: Uint8Array, ref: PDFRef, kind: 'string' | 'stream'): Promise<Uint8Array> {
    const method = kind === 'string' ? this.strings : this.streams;
    if (method === 'none') return data;
    const key = this.objectKey(ref, method);
    return method === 'rc4' ? rc4(key, data) : aesEncrypt(key, data);
  }

  /** The key for one object's strings and streams (algorithm 1); the file key itself from revision 5. */
  private objectKey(ref: PDFRef, method: Method): Uint8Array {
    if (this.revision >= 5) return this.key;
    const { objectNumber: n, generationNumber: g } = ref;
    const salt = method === 'aes' ? SALT : new Uint8Array();
    const input = concatBytes(this.key, Uint8Array.of(n, n >> 8, n >> 16, g, g >> 8), salt);
    return md5(input).subarray(0, Math.min(this.key.length + 5, 16));
  }
}

const documents = new WeakMap<PDFDocument, Encryption>();
/** The encryption of a document opened by `loadEditable` (or a sample cut from one); undefined if none. */
export const encryptionOf = (doc: PDFDocument): Encryption | undefined => documents.get(doc);
export const setEncryption = (doc: PDFDocument, encryption: Encryption): void => {
  documents.set(doc, encryption);
};
/**
 * Have a document that was opened with its password saved without it, and so without its owner's
 * restrictions (ADR 82). A file anyone can open is left as it is: its restrictions are its owner's
 * (ADR 35), and no password was typed for it.
 */
export const dropPassword = (doc: PDFDocument): void => {
  if (!encryptionOf(doc)?.password) return;
  documents.delete(doc);
  delete doc.context.trailerInfo.Encrypt;
};

const number = (dict: PDFDict, key: string): number | undefined => {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};
const bytesOf = (object: PDFObject | undefined): Uint8Array =>
  object instanceof PDFString || object instanceof PDFHexString ? object.asBytes() : new Uint8Array();

/**
 * The encryption of the document whose trailer is in `context`, opened with the empty user password or,
 * failing that, with `password` as its user or owner password. Throws `ProtectedPdfError`: `password`
 * when it needs a password and none was given, `incorrect` when `password` doesn't open it,
 * `unsupported` for anything but the standard security handler as described above. Permissions are
 * for the caller to check.
 */
export async function openEncryption(context: PDFContext, password?: string): Promise<Encryption> {
  const dict = context.lookup(context.trailerInfo.Encrypt);
  if (!(dict instanceof PDFDict) || dict.lookup(PDFName.of('Filter'))?.toString() !== '/Standard') {
    throw new ProtectedPdfError('unsupported');
  }
  const version = number(dict, 'V') ?? 0;
  const revision = number(dict, 'R') ?? 0;
  const permissions = (number(dict, 'P') ?? 0) | 0;
  const owner = bytesOf(dict.lookup(PDFName.of('O')));
  const user = bytesOf(dict.lookup(PDFName.of('U')));
  const encryptMetadata = dict.lookup(PDFName.of('EncryptMetadata'))?.toString() !== 'false';
  const ids = context.lookup(context.trailerInfo.ID);
  const id = bytesOf(ids instanceof PDFArray ? context.lookup(ids.get(0)) : undefined);

  let strings: Method;
  let streams: Method;
  let length: number;
  let attachmentsApart = false;
  if (version === 1 || version === 2) {
    [strings, streams] = ['rc4', 'rc4'];
    length = version === 1 ? 5 : (number(dict, 'Length') ?? 40) / 8;
  } else if (version === 4 || version === 5) {
    const filters = dict.lookup(PDFName.of('CF'));
    const method = (key: string): Method => {
      const name = dict.lookup(PDFName.of(key))?.toString() ?? '/Identity';
      if (name === '/Identity') return 'none';
      const filter = filters instanceof PDFDict ? filters.lookup(PDFName.of(name.slice(1))) : undefined;
      const cfm = filter instanceof PDFDict ? filter.lookup(PDFName.of('CFM'))?.toString() : undefined;
      if (cfm === '/None') return 'none';
      if (cfm === '/V2' && version === 4) return 'rc4';
      if ((cfm === '/AESV2' && version === 4) || (cfm === '/AESV3' && version === 5)) return 'aes';
      throw new ProtectedPdfError('unsupported');
    };
    [strings, streams] = [method('StrF'), method('StmF')];
    if (dict.has(PDFName.of('EFF'))) {
      try {
        attachmentsApart = method('EFF') !== streams;
      } catch {
        attachmentsApart = true; // a method this doesn't know: the rest of the file still opens
      }
    }
    length = version === 5 ? 32 : 16;
  } else {
    throw new ProtectedPdfError('unsupported');
  }
  if (!Number.isInteger(length) || length < 5 || length > 32) throw new ProtectedPdfError('unsupported');

  /**
   * The file key if `password` (its bytes) is the user password or, unless `userOnly`, the owner
   * password; undefined if neither.
   */
  let open: (password: Uint8Array, userOnly?: boolean) => Promise<Uint8Array | undefined>;
  if (revision >= 2 && revision <= 4) {
    // /U is compared whole for revision 2, its first 16 bytes after (as pdf.js does).
    if (user.length < (revision === 2 ? 32 : 16)) throw new ProtectedPdfError('unsupported');
    const asUser = (padded: Uint8Array) => {
      const key = fileKey(revision, length, padded, owner, permissions, id, encryptMetadata);
      return opens(revision, key, user, id) ? key : undefined;
    };
    open = async (password, userOnly) =>
      asUser(pad(password)) ??
      (userOnly ? undefined : asUser(userFromOwner(revision, length, pad(password), owner)));
  } else if (revision === 5 || revision === 6) {
    if (user.length < 48) throw new ProtectedPdfError('unsupported');
    const hash = (password: Uint8Array, salt: Uint8Array, userData: Uint8Array) =>
      revision === 6 ? hash2B(password, salt, userData) : sha(256, concatBytes(password, salt, userData));
    // The file key, kept encrypted with a key made from each password (algorithm 2.A).
    const unwrap = async (intermediate: Uint8Array, name: 'UE' | 'OE') => {
      const encryptedKey = bytesOf(dict.lookup(PDFName.of(name)));
      if (encryptedKey.length !== 32) throw new ProtectedPdfError('unsupported');
      return aesDecryptBlocks(intermediate, new Uint8Array(16), encryptedKey);
    };
    const none = new Uint8Array();
    open = async (typed, userOnly) => {
      const password = typed.subarray(0, 127);
      if (equal(await hash(password, user.subarray(32, 40), none), user.subarray(0, 32))) {
        return unwrap(await hash(password, user.subarray(40, 48), none), 'UE');
      }
      if (userOnly || owner.length < 48) return undefined;
      const userData = user.subarray(0, 48);
      if (equal(await hash(password, owner.subarray(32, 40), userData), owner.subarray(0, 32))) {
        return unwrap(await hash(password, owner.subarray(40, 48), userData), 'OE');
      }
      return undefined;
    };
  } else {
    throw new ProtectedPdfError('unsupported');
  }

  const encryption = (key: Uint8Array, typed?: string) =>
    new Encryption(key, revision, strings, streams, encryptMetadata, permissions, typed, attachmentsApart);
  // The empty password first, as the user password only (as pdf.js, which draws the pages, tries it):
  // most protected files open with it (ADR 35).
  const anyone = await open(new Uint8Array(), true);
  if (anyone) return encryption(anyone);
  if (!password) throw new ProtectedPdfError('password');
  for (const bytes of passwordBytes(password, revision)) {
    const key = await open(bytes);
    // pdf.js takes each character's low byte up to revision 4, so it is given those bytes; from
    // revision 5 it encodes the password as these candidates were, so it is given the password.
    if (key) return encryption(key, revision <= 4 ? String.fromCharCode(...bytes) : password);
  }
  throw new ProtectedPdfError('incorrect');
}

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Each character's low byte: how pdf.js reads a password up to revision 4 (Latin-1, for typed text). */
const lowBytes = (text: string) =>
  Uint8Array.from({ length: text.length }, (_, i) => text.charCodeAt(i) & 0xff);

/**
 * The characters PDFDocEncoding (ISO 32000-2, Annex D) puts where Latin-1 has control codes, by byte:
 * 0x18-0x1F and 0x80-0x9E, and the euro sign at 0xA0 (pdf.js's `PDFStringTranslateTable`).
 */
const PDF_DOC_ENCODING = new Map<number, number>(
  [
    [0x18, '\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc'],
    [
      0x80,
      '\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c\u201d\u2018' +
        '\u2019\u201a\u2122\ufb01\ufb02\u0141\u0152\u0160\u0178\u017d\u0131\u0142\u0153\u0161\u017e',
    ],
    [0xa0, '\u20ac'],
  ].flatMap(([start, chars]) =>
    [...(chars as string)].map((char, i) => [char.charCodeAt(0), (start as number) + i] as [number, number]),
  ),
);

/**
 * A password in PDFDocEncoding, as the standard has it up to revision 4 (and qpdf and Acrobat write it):
 * Latin-1, with the characters above in their own places; null if it has one that it can't encode.
 */
function pdfDocBytes(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const byte =
      PDF_DOC_ENCODING.get(code) ?? (code < 0x100 && !(code >= 0x80 && code <= 0xa0) ? code : null);
    if (byte === null) return null;
    bytes.push(byte);
  }
  return Uint8Array.from(bytes);
}

/** UTF-8, a password's encoding from revision 5 (low bytes for text it can't encode, as pdf.js does). */
function utf8(text: string): Uint8Array {
  try {
    encodeURIComponent(text); // throws for a lone surrogate
  } catch {
    return lowBytes(text);
  }
  return new TextEncoder().encode(text);
}

/** SASLprep (RFC 4013) as pdf.js applies it for revision 6: odd spaces made plain, some marks dropped. */
const saslPrep = (text: string) =>
  text
    .replace(/[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u00ad\u034f\u1806\u180b-\u180d\u200c\u200d\u2060\ufe00-\ufe0f\ufeff]/g, '')
    .normalize('NFKC');

/**
 * The bytes a typed password may stand for. Up to revision 4: each character's low byte, as pdf.js
 * reads it, and its PDFDocEncoding, as the standard has it (they differ for the euro sign, curly quotes,
 * dashes and letters such as Ł); pdf.js is then given the bytes that opened the file. From revision 5,
 * as pdf.js reads it too: UTF-8, for revision 6 after SASLprep and then, if that changed it, as typed.
 */
function passwordBytes(password: string, revision: number): Uint8Array[] {
  if (revision <= 4) {
    const low = lowBytes(password);
    const standard = pdfDocBytes(password);
    return standard && !equal(standard, low) ? [low, standard] : [low];
  }
  if (revision === 5) return [utf8(password)];
  const prepared = saslPrep(password);
  return prepared === password ? [utf8(password)] : [utf8(prepared), utf8(password)];
}

/** A password's bytes, cut or padded to 32 (algorithm 2, step a). */
function pad(password: Uint8Array): Uint8Array {
  const padded = new Uint8Array(32);
  const n = Math.min(32, password.length);
  padded.set(password.subarray(0, n));
  padded.set(PADDING.subarray(0, 32 - n), n);
  return padded;
}

/** Algorithm 2: the file key from a padded user password (revisions 2-4). */
function fileKey(
  revision: number,
  length: number,
  padded: Uint8Array,
  owner: Uint8Array,
  permissions: number,
  id: Uint8Array,
  encryptMetadata: boolean,
): Uint8Array {
  const p = Uint8Array.of(permissions, permissions >> 8, permissions >> 16, permissions >> 24);
  const unencryptedMetadata =
    revision >= 4 && !encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : new Uint8Array();
  let hash = md5(concatBytes(padded, owner.subarray(0, 32), p, id, unencryptedMetadata));
  const n = revision === 2 ? 5 : length;
  if (revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, n));
  return hash.slice(0, n);
}

/** Algorithms 4 and 5 (revisions 2-4): whether `key` is the file key, checked against /U. */
function opens(revision: number, key: Uint8Array, user: Uint8Array, id: Uint8Array): boolean {
  if (revision === 2) return rc4(key, PADDING).every((b, i) => b === user[i]);
  let x = rc4(key, md5(concatBytes(PADDING, id)));
  for (let i = 1; i <= 19; i++)
    x = rc4(
      key.map((b) => b ^ i),
      x,
    );
  return x.every((b, i) => b === user[i]);
}

/**
 * Algorithm 7, steps a-b (revisions 2-4): the padded user password that /O holds, decrypted with the
 * key algorithm 3 (steps a-d) makes from a padded owner password.
 */
function userFromOwner(revision: number, length: number, padded: Uint8Array, owner: Uint8Array): Uint8Array {
  let hash = md5(padded);
  if (revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash);
  const key = hash.subarray(0, revision === 2 ? 5 : length);
  let x = owner.subarray(0, 32);
  if (revision === 2) return rc4(key, x);
  for (let i = 19; i >= 0; i--)
    x = rc4(
      key.map((b) => b ^ i),
      x,
    );
  return x;
}

/** Algorithm 2.B (revision 6): a password's hash with a salt and, for the owner password, /U. */
async function hash2B(password: Uint8Array, salt: Uint8Array, userData: Uint8Array): Promise<Uint8Array> {
  let k = await sha(256, concatBytes(password, salt, userData));
  let e: Uint8Array = Uint8Array.of(0);
  for (let i = 0; i < 64 || (e.at(-1) as number) > i - 32; i++) {
    const block = concatBytes(password, k, userData);
    const k1 = new Uint8Array(block.length * 64);
    for (let r = 0; r < 64; r++) k1.set(block, r * block.length);
    e = await aesEncryptBlocks(k.subarray(0, 16), k.subarray(16, 32), k1);
    let remainder = 0;
    for (let j = 0; j < 16; j++) remainder += e[j] as number;
    k = await sha(([256, 384, 512] as const)[remainder % 3] as 256 | 384 | 512, e);
  }
  return k.subarray(0, 32);
}

/** Streams that are never encrypted: cross-reference streams; object streams are decrypted whole. */
function streamType(stream: PDFStream): string | undefined {
  return stream.dict.lookup(TYPE)?.toString();
}

/** A signature's /Contents is never encrypted (7.6.2). */
const isSignature = (dict: PDFDict) =>
  ['/Sig', '/DocTimeStamp'].includes(dict.lookup(TYPE)?.toString() ?? '');

/** Whether a stream's own filters include a crypt filter, which this doesn't implement. */
function hasCryptFilter(stream: PDFStream): boolean {
  const filter = stream.dict.lookup(PDFName.of('Filter'));
  const names = filter instanceof PDFArray ? filter.asArray() : [filter];
  return names.some((name) => name?.toString() === '/Crypt');
}

/**
 * Every string and stream of every indirect object `context` holds, decrypted in place, except
 * objects that came out of object streams (`plain`: decrypted with their stream), the /Encrypt
 * dictionary, cross-reference and object streams, and an unencrypted metadata stream.
 */
export async function decryptObjects(
  context: PDFContext,
  encryption: Encryption,
  plain: ReadonlySet<PDFRef>,
): Promise<void> {
  const encryptRef = context.trailerInfo.Encrypt;
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (plain.has(ref) || ref === encryptRef) continue;
    const strings = (value: PDFObject) =>
      mapStrings(value, (bytes) => encryption.decrypt(bytes, ref, 'string'));
    if (object instanceof PDFRawStream) {
      const type = streamType(object);
      if (type === '/XRef' || type === '/ObjStm') continue;
      if (hasCryptFilter(object)) throw new ProtectedPdfError('unsupported');
      await strings(object.dict);
      if (type === '/Metadata' && !encryption.encryptMetadata) continue;
      context.assign(
        ref,
        PDFRawStream.of(object.dict, await encryption.decrypt(object.contents, ref, 'stream')),
      );
    } else {
      const decrypted = await strings(object);
      if (decrypted !== object) context.assign(ref, decrypted);
    }
  }
}

/**
 * Every indirect object `doc` holds, its strings and streams encrypted, as copies (pdf-lib and this
 * pipeline may share a direct object between two indirect objects, which must each be encrypted with
 * their own key), except the /Encrypt dictionary and an unencrypted metadata stream.
 */
export async function encryptObjects(doc: PDFDocument, encryption: Encryption): Promise<void> {
  const { context } = doc;
  const encryptRef = context.trailerInfo.Encrypt;
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (ref === encryptRef) continue;
    const strings = (value: PDFObject) =>
      mapStrings(value, (bytes) => encryption.encrypt(bytes, ref, 'string'), true);
    if (object instanceof PDFStream) {
      const type = streamType(object);
      if (type === '/XRef' || type === '/ObjStm') continue;
      const contents = object.getContents();
      object.updateDict(); // its /Filter and /Length as they will be written
      const dict = (await strings(object.dict)) as PDFDict;
      const data =
        type === '/Metadata' && !encryption.encryptMetadata
          ? contents
          : await encryption.encrypt(contents, ref, 'stream');
      context.assign(ref, PDFRawStream.of(dict, data));
    } else {
      context.assign(ref, await strings(object));
    }
  }
}

/**
 * `value` with every string replaced by `f` of its bytes (as a hex string). Dictionaries and arrays
 * are changed in place, or, with `copy`, copied. A signature's /Contents is left as it is.
 */
async function mapStrings(
  value: PDFObject,
  f: (bytes: Uint8Array) => Promise<Uint8Array>,
  copy = false,
): Promise<PDFObject> {
  if (value instanceof PDFString || value instanceof PDFHexString) {
    return PDFHexString.of(
      Array.from(await f(value.asBytes()), (b) => b.toString(16).padStart(2, '0')).join(''),
    );
  }
  if (value instanceof PDFDict) {
    const target = copy ? value.clone() : value;
    const signature = isSignature(value);
    for (const [key, entry] of value.entries()) {
      if (signature && key.toString() === '/Contents') continue;
      const mapped = await mapStrings(entry, f, copy);
      if (mapped !== entry || copy) target.set(key, mapped);
    }
    return target;
  }
  if (value instanceof PDFArray) {
    const target = copy ? value.clone() : value;
    for (let i = 0; i < value.size(); i++) {
      const entry = value.get(i);
      const mapped = await mapStrings(entry, f, copy);
      if (mapped !== entry || copy) target.set(i, mapped);
    }
    return target;
  }
  return value;
}
