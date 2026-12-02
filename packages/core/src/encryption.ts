// PDFs protected only by an owner password (ADR 35): anyone can open them (the user password is
// empty), but the owner set restrictions. ClearScan opens them with the empty password, reads and
// edits them decrypted, and saves the output encrypted again with the same key, /Encrypt dictionary
// and file ID: the owner password and the permissions stay as they were. pdf-lib can't decrypt, so
// this implements PDF's standard security handler (ISO 32000-2, 7.6.4): RC4 and AES, revisions 2-6.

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
    /** password: it needs one to open; permissions: its owner forbids changes or copying text;
     * unsupported: a security handler or option this doesn't implement. */
    readonly reason: 'password' | 'permissions' | 'unsupported',
  ) {
    super(`Protected PDF: ${reason}`);
    this.name = 'ProtectedPdfError';
  }
}

/** The empty password, padded (7.6.4.3.2, step a). */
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

const number = (dict: PDFDict, key: string): number | undefined => {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};
const bytesOf = (object: PDFObject | undefined): Uint8Array =>
  object instanceof PDFString || object instanceof PDFHexString ? object.asBytes() : new Uint8Array();

/**
 * The encryption of the document whose trailer is in `context`, opened with the empty user password.
 * Throws `ProtectedPdfError`: `password` when the user password isn't empty, `unsupported` for anything
 * but the standard security handler as described above. Permissions are for the caller to check.
 */
export async function openEncryption(context: PDFContext): Promise<Encryption> {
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
    length = version === 5 ? 32 : 16;
  } else {
    throw new ProtectedPdfError('unsupported');
  }
  if (!Number.isInteger(length) || length < 5 || length > 32) throw new ProtectedPdfError('unsupported');

  let key: Uint8Array;
  if (revision >= 2 && revision <= 4) {
    key = fileKey(revision, length, owner, permissions, id, encryptMetadata);
    if (!emptyUserPassword(revision, key, user, id)) throw new ProtectedPdfError('password');
  } else if (revision === 5 || revision === 6) {
    if (user.length < 48) throw new ProtectedPdfError('unsupported');
    const hash = (salt: Uint8Array) => (revision === 6 ? hash2B(salt) : sha(256, salt));
    const check = await hash(user.subarray(32, 40));
    if (!check.every((b, i) => b === user[i])) throw new ProtectedPdfError('password');
    const intermediate = await hash(user.subarray(40, 48));
    const encryptedKey = bytesOf(dict.lookup(PDFName.of('UE')));
    if (encryptedKey.length !== 32) throw new ProtectedPdfError('unsupported');
    key = await aesDecryptBlocks(intermediate, new Uint8Array(16), encryptedKey);
  } else {
    throw new ProtectedPdfError('unsupported');
  }
  return new Encryption(key, revision, strings, streams, encryptMetadata, permissions);
}

/** Algorithm 2: the file key from the empty user password (revisions 2-4). */
function fileKey(
  revision: number,
  length: number,
  owner: Uint8Array,
  permissions: number,
  id: Uint8Array,
  encryptMetadata: boolean,
): Uint8Array {
  const p = Uint8Array.of(permissions, permissions >> 8, permissions >> 16, permissions >> 24);
  const unencryptedMetadata =
    revision >= 4 && !encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : new Uint8Array();
  let hash = md5(concatBytes(PADDING, owner.subarray(0, 32), p, id, unencryptedMetadata));
  const n = revision === 2 ? 5 : length;
  if (revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, n));
  return hash.slice(0, n);
}

/** Algorithms 4 and 5: whether `key` (from the empty password) opens the document. */
function emptyUserPassword(revision: number, key: Uint8Array, user: Uint8Array, id: Uint8Array): boolean {
  if (revision === 2) return rc4(key, PADDING).every((b, i) => b === user[i]);
  let x = rc4(key, md5(concatBytes(PADDING, id)));
  for (let i = 1; i <= 19; i++)
    x = rc4(
      key.map((b) => b ^ i),
      x,
    );
  return x.every((b, i) => b === user[i]);
}

/** Algorithm 2.B (revision 6) for the empty password and a user salt. */
async function hash2B(salt: Uint8Array): Promise<Uint8Array> {
  let k = await sha(256, salt);
  let e: Uint8Array = Uint8Array.of(0);
  for (let i = 0; i < 64 || (e.at(-1) as number) > i - 32; i++) {
    const block = k; // password (empty) + K + user data (empty for the user password)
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
