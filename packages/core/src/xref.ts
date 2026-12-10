// Loading the editable (pdf-lib) copy so it holds the same objects as pdf.js's copy (ADR 19).
//
// pdf-lib reads a file front to back and never consults the cross-reference table: when an object
// number is defined twice, the copy nearer the end of the file wins. pdf.js, like every viewer, looks
// objects up through the xref chain (the section `startxref` points at, then its /XRefStm, then /Prev,
// first entry wins). For ordinary incremental updates both rules give the newest revision, but a file
// can also carry a stray or out-of-order copy that the xref does not point at. Then the two libraries
// read different page trees, fonts or images, and the text layer recognised from pdf.js's pages is
// grafted onto pdf-lib's pages: on the wrong page, silently.
//
// So after pdf-lib's parse, every object it saw more than once is replaced by the copy the xref
// points at, when that entry leads to its object. pdf.js gives up on the xref only when it cannot read
// one, or when opening the document (trailer, catalog, first and last page) meets a bad entry; it then
// rebuilds it by scanning the file, and its scan keeps the last definition: what pdf-lib already did,
// so nothing is replaced.

import {
  decodePDFRawStream,
  ParseSpeeds,
  PDFArray,
  type PDFContext,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  type PDFObject,
  PDFObjectParser,
  PDFObjectStreamParser,
  PDFParser,
  PDFRawStream,
  PDFRef,
  PDFXRefStreamParser,
} from 'pdf-lib';
import {
  decryptObjects,
  type Encryption,
  openEncryption,
  ProtectedPdfError,
  setEncryption,
} from './encryption';

/**
 * What `PDFDocument.load(bytes, { updateMetadata: false })` returns, with duplicates resolved by the
 * xref, and, for a protected file, decrypted: opened with the empty password (ADR 35) or with
 * `password` (ADR 53). Its encryption is kept with the document (`encryptionOf`) for saving. Throws
 * `ProtectedPdfError` for a protected file that can't be opened, or that opens without a password but
 * whose owner forbids changing it or copying its text.
 */
export async function loadEditable(bytes: Uint8Array, password?: string): Promise<PDFDocument> {
  // An encrypted file's object streams can only be read once the trailer is known: set them aside.
  const mayBeEncrypted = contains(bytes, ENCRYPT);
  let parser = new RecordingParser(bytes, mayBeEncrypted ? { keepObjectStreams: true } : {});
  let context = await parser.parseDocument();
  parser.stopRecording();
  if (context.trailerInfo.Encrypt) {
    const encryption = await openEncryption(context, password);
    // A file anyone can open keeps its owner's restrictions (ADR 35). One opened with its password
    // converts whatever they are: the person who has the password decides (ADR 53).
    if (!encryption.password && !encryption.allowsChanges) throw new ProtectedPdfError('permissions');
    // Parsed again, each object stream decrypted before its objects are read. Duplicates are not
    // resolved through the xref here (the xref reader can't decrypt object streams).
    parser = new RecordingParser(bytes, { decrypt: encryption, lengths: context });
    context = await parser.parseDocument();
    parser.stopRecording();
    await decryptObjects(context, encryption, parser.fromObjectStreams);
    const doc = new (PDFDocument as unknown as DocumentConstructor)(context, true, false);
    setEncryption(doc, encryption);
    return doc;
  }
  if (mayBeEncrypted) {
    // Not encrypted after all ("/Encrypt" appeared in its data): read it as any other file.
    parser = new RecordingParser(bytes);
    context = await parser.parseDocument();
    parser.stopRecording();
  }
  if (parser.redefined.size > 0) useXrefCopies(bytes, context, parser.redefined);
  // PDFDocument.load is this parse plus this constructor call; the constructor is private only in the
  // type declarations. It still throws pdf-lib's EncryptedPDFError for encrypted files.
  return new (PDFDocument as unknown as DocumentConstructor)(context, false, false);
}

type DocumentConstructor = new (
  context: PDFContext,
  ignoreEncryption: boolean,
  updateMetadata: boolean,
) => PDFDocument;

const ENCRYPT = [...'/Encrypt'].map((c) => c.charCodeAt(0));
const ENDOBJ = [...'endobj'].map((c) => c.charCodeAt(0));
const LENGTH = PDFName.of('Length');
const OBJ_STM = PDFName.of('ObjStm');
const XREF = PDFName.of('XRef');

function contains(bytes: Uint8Array, word: readonly number[]): boolean {
  for (let i = bytes.indexOf(word[0] as number); i >= 0; i = bytes.indexOf(word[0] as number, i + 1)) {
    if (word.every((b, k) => bytes[i + k] === b)) return true;
  }
  return false;
}

/** The parts of pdf-lib's parser that object streams are read with (private in its types). */
interface ParserInternals {
  parseIndirectObject(): Promise<PDFRef>;
  parseIndirectObjectHeader(): PDFRef;
  parseObject(): PDFObject;
  parseDict(): PDFDict;
  skipWhitespaceAndComments(): void;
  matchKeyword(keyword: number[]): boolean;
}

/**
 * pdf-lib's own parser (same speed and options as PDFDocument.load), noting refs assigned more than
 * once. For encrypted files (ADR 35), object streams are either kept as they are, unread
 * (`keepObjectStreams`), or decrypted before their objects are read (`decrypt`); the refs that came out
 * of them are noted, since their strings and streams are no longer encrypted. `lengths`, a first parse
 * of the same file, gives the streams whose /Length is a reference their length.
 */
class RecordingParser extends PDFParser {
  readonly redefined = new Set<PDFRef>();
  readonly fromObjectStreams = new Set<PDFRef>();
  private readonly originalAssign: PDFContext['assign'];
  private inObjectStream = false;

  constructor(
    bytes: Uint8Array,
    options: { keepObjectStreams?: boolean; decrypt?: Encryption; lengths?: PDFContext } = {},
  ) {
    super(bytes, ParseSpeeds.Slow);
    const { context, redefined, fromObjectStreams } = this;
    const assign = (this.originalAssign = context.assign);
    // Top-level objects and object-stream members both go through context.assign, in file order.
    context.assign = (ref: PDFRef, object: PDFObject) => {
      if (context.lookup(ref) !== undefined) redefined.add(ref);
      // The copy read last is the one kept: an update can redefine an object stream's object outside it.
      if (this.inObjectStream) fromObjectStreams.add(ref);
      else fromObjectStreams.delete(ref);
      assign.call(context, ref, object);
    };
    if (!options.keepObjectStreams && !options.decrypt) return;
    // pdf-lib's parseIndirectObject, but for what it does with an object stream.
    const self = this as unknown as ParserInternals;
    self.parseIndirectObject = async () => {
      const ref = self.parseIndirectObjectHeader();
      self.skipWhitespaceAndComments();
      const object = self.parseObject();
      self.skipWhitespaceAndComments();
      self.matchKeyword(ENDOBJ);
      const type = object instanceof PDFRawStream ? object.dict.lookup(PDFName.of('Type')) : undefined;
      if (object instanceof PDFRawStream && type === OBJ_STM && options.decrypt) {
        const contents = await options.decrypt.decrypt(object.contents, ref, 'stream');
        this.inObjectStream = true;
        try {
          await PDFObjectStreamParser.forStream(PDFRawStream.of(object.dict, contents)).parseIntoContext();
        } finally {
          this.inObjectStream = false;
        }
      } else if (object instanceof PDFRawStream && type === XREF) {
        PDFXRefStreamParser.forStream(object).parseIntoContext();
      } else {
        context.assign(ref, object);
      }
      return ref;
    };
    const { lengths } = options;
    if (!lengths) return;
    // pdf-lib reads a stream to its /Length only when that is a number. Otherwise it looks for
    // "endstream" and drops the end of line before it, taking encrypted data that ends in a CR (before
    // an LF) for a CRLF: the stream lost its last byte, and AES its last block. Given the number,
    // pdf-lib reads that many bytes, and still looks for "endstream" if they aren't followed by it.
    const parseDict = self.parseDict.bind(self);
    self.parseDict = () => {
      const dict = parseDict();
      const length = dict.get(LENGTH);
      const known = length instanceof PDFRef ? lengths.lookup(length) : undefined;
      if (known instanceof PDFNumber) dict.set(LENGTH, known);
      return dict;
    };
  }

  stopRecording(): void {
    this.context.assign = this.originalAssign;
  }
}

function useXrefCopies(bytes: Uint8Array, context: PDFContext, redefined: ReadonlySet<PDFRef>): void {
  let xref: Xref | null;
  try {
    xref = Xref.read(bytes, context);
  } catch {
    // Never fail a file pdf-lib could open over this extra step: keep its copies.
    return;
  }
  if (!xref) return;
  for (const ref of redefined) {
    const object = xref.fetch(ref);
    if (object !== undefined) context.assign(ref, object);
  }
}

interface Entry {
  free: boolean;
  /** In an object stream: `offset` is the stream's object number and `gen` the index in it. */
  compressed: boolean;
  offset: number;
  gen: number;
}

interface ObjectStream {
  data: Uint8Array;
  first: number;
  numbers: number[];
  offsets: number[];
}

/** pdf.js's XRefEntryException: an entry in use that does not lead to its own object. */
class BadEntry extends Error {}

const PAGE = PDFName.of('Page');
const KIDS = PDFName.of('Kids');

/** The xref chain as pdf.js reads and uses it (XRef and Catalog in pdf.js's worker). */
class Xref {
  private readonly entries = new Map<number, Entry>();
  private readonly objects = new Map<string, PDFObject | null>();
  private readonly streams = new Map<number, ObjectStream>();
  /** The ref each dictionary was fetched by (pdf.js's objId), for the page-count cache. */
  private readonly ids = new WeakMap<PDFDict, string>();
  /** The trailer of the first section read (pdf.js's topDict). */
  private trailer: PDFDict | undefined;

  private constructor(
    private readonly bytes: Uint8Array,
    private readonly context: PDFContext,
    /** Where `%PDF-` starts: pdf.js measures every offset from there. */
    private readonly start: number,
  ) {}

  /**
   * The xref, or null when pdf.js does not keep using it for this file: no section could be read, or
   * opening the document meets a bad entry, after which pdf.js rebuilds the xref by scanning the file.
   */
  static read(bytes: Uint8Array, context: PDFContext): Xref | null {
    const xref = new Xref(bytes, context, headerOffset(bytes));
    xref.readChain();
    return xref.trailer && !xref.rebuildsOnLoad(xref.trailer) ? xref : null;
  }

  /** The copy pdf.js uses for `ref`, or undefined to keep pdf-lib's (entry free, missing or bad). */
  fetch(ref: PDFRef): PDFObject | undefined {
    try {
      return this.resolve(ref) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private readChain(): void {
    const queue = [this.startXref()];
    const seen = new Set<number>();
    const xrefStreams = new Set<number>();
    // Like pdf.js: a section that fails is skipped and the chain goes on with what is queued.
    for (; queue.length > 0; queue.shift()) {
      const offset = queue[0]!;
      if (seen.has(offset)) continue;
      seen.add(offset);
      try {
        const lexer = new Lexer(this.bytes, this.start + offset);
        const first = lexer.next();
        let dict: PDFDict;
        if (first === 'xref') {
          dict = this.readTable(lexer);
          const stream = dict.lookup(PDFName.of('XRefStm'));
          if (stream instanceof PDFNumber && !xrefStreams.has(stream.asNumber())) {
            xrefStreams.add(stream.asNumber());
            queue.push(stream.asNumber());
          }
        } else if (typeof first === 'number') {
          dict = this.readStream(lexer, first);
        } else {
          continue;
        }
        this.trailer ??= dict;
        const prev = dict.lookup(PDFName.of('Prev'));
        if (prev instanceof PDFNumber) queue.push(prev.asNumber());
      } catch {
        // pdf.js logs and moves on to the next queued section.
      }
    }
  }

  /** A classic table section after its `xref` keyword; returns the trailer dictionary. */
  private readTable(lexer: Lexer): PDFDict {
    for (;;) {
      const token = lexer.next();
      if (token === 'trailer') break;
      let first = token;
      const count = lexer.next();
      if (!Number.isInteger(first) || !Number.isInteger(count)) throw new Error('bad subsection');
      for (let i = 0; i < (count as number); i++) {
        const offset = lexer.next();
        const gen = lexer.next();
        const type = lexer.next();
        if (!Number.isInteger(offset) || !Number.isInteger(gen) || (type !== 'f' && type !== 'n')) {
          throw new Error('bad entry');
        }
        // pdf.js's fix for tables that wrongly start at 1.
        if (i === 0 && type === 'f' && first === 1) first = 0;
        this.add((first as number) + i, {
          free: type === 'f',
          compressed: false,
          offset: offset as number,
          gen: gen as number,
        });
      }
    }
    const zero = this.entries.get(0);
    if (zero && !zero.free) throw new Error('first entry in use');
    const trailer = PDFObjectParser.forBytes(this.bytes.subarray(lexer.pos), this.context).parseObject();
    if (trailer instanceof PDFRawStream) return trailer.dict;
    if (trailer instanceof PDFDict) return trailer;
    throw new Error('no trailer');
  }

  /** A cross-reference stream (`num gen obj << ... >> stream`); returns its dictionary. */
  private readStream(lexer: Lexer, num: number): PDFDict {
    const gen = lexer.next();
    if (!Number.isInteger(gen) || lexer.next() !== 'obj') throw new Error('bad xref stream');
    const stream = PDFObjectParser.forBytes(this.bytes.subarray(lexer.pos), this.context).parseObject();
    if (!(stream instanceof PDFRawStream)) throw new Error(`object ${num} is not a stream`);
    // pdf-lib's parser for these also copies the stream's trailer keys into the context; keep ours.
    const trailerInfo = this.context.trailerInfo;
    try {
      for (const entry of PDFXRefStreamParser.forStream(stream).parseIntoContext()) {
        this.add(entry.ref.objectNumber, {
          free: entry.deleted,
          compressed: entry.inObjectStream,
          offset: entry.offset,
          gen: entry.ref.generationNumber,
        });
      }
    } finally {
      this.context.trailerInfo = trailerInfo;
    }
    return stream.dict;
  }

  /** The newest section is read first, so an entry already there wins. */
  private add(num: number, entry: Entry): void {
    if (!this.entries.has(num)) this.entries.set(num, entry);
  }

  /**
   * Whether pdf.js, opening this file, rebuilds the xref by scanning. It does when reading /Root or
   * /Pages fails (XRef.parse), or when a bad entry turns up on the way to the first page
   * (checkFirstPage) or the last page (checkLastPage, which on any other failure walks the whole page
   * tree). A bad entry anywhere else only fails the object that uses it; the xref stays in use.
   * Linearized files are walked like any other; pdf.js reads their first page directly and their page
   * count from /N, which can only matter for one that also has a bad entry on its page-tree path.
   */
  private rebuildsOnLoad(trailer: PDFDict): boolean {
    let catalog: PDFDict;
    let pages: PDFDict;
    try {
      const root = this.get(trailer, 'Root');
      if (!(root instanceof PDFDict)) return true;
      const found = this.get(root, 'Pages');
      if (!(found instanceof PDFDict)) return true;
      catalog = root;
      pages = found;
    } catch {
      return true;
    }
    const pagesRef = catalog.get(PDFName.of('Pages'));
    // pdf.js's pageKidsCountCache, shared by its page lookups.
    const counts = new Map<string, number>();
    try {
      this.findPage(pages, pagesRef, 0, counts);
    } catch (error) {
      if (error instanceof BadEntry) return true;
    }
    try {
      const count = this.get(pages, 'Count');
      if (!(count instanceof PDFNumber) || !Number.isInteger(count.asNumber())) throw new Error('bad /Count');
      if (count.asNumber() > 1) this.findPage(pages, pagesRef, count.asNumber() - 1, counts);
    } catch (error) {
      return error instanceof BadEntry || this.walkMeetsBadEntry(pages, pagesRef);
    }
    return false;
  }

  /** pdf.js's Catalog.getPageDict: the walk to one page, skipping subtrees by their /Count. */
  private findPage(
    pages: PDFDict,
    pagesRef: PDFObject | undefined,
    index: number,
    counts: Map<string, number>,
  ): void {
    const stack: (PDFObject | null | undefined)[] = [pages];
    const visited = new Set<string>();
    if (pagesRef instanceof PDFRef) visited.add(pagesRef.toString());
    let current = 0;
    while (stack.length > 0) {
      const node = stack.pop();
      if (node instanceof PDFRef) {
        const key = node.toString();
        const count = counts.get(key);
        if (count !== undefined && current + count <= index) {
          current += count;
          continue;
        }
        if (visited.has(key)) throw new Error('page tree cycle');
        visited.add(key);
        const object = this.resolve(node);
        if (object instanceof PDFDict && this.isPage(object)) {
          if (!counts.has(key)) counts.set(key, 1);
          if (current === index) return;
          current++;
          continue;
        }
        stack.push(object);
        continue;
      }
      if (!(node instanceof PDFDict)) throw new Error('page tree node is not a dictionary');
      const count = this.get(node, 'Count');
      if (count instanceof PDFNumber && Number.isInteger(count.asNumber()) && count.asNumber() >= 0) {
        const id = this.ids.get(node);
        if (id !== undefined && !counts.has(id)) counts.set(id, count.asNumber());
        if (current + count.asNumber() <= index) {
          current += count.asNumber();
          continue;
        }
      }
      const kids = this.get(node, 'Kids');
      if (!(kids instanceof PDFArray)) {
        if (!this.isPage(node)) throw new Error('/Kids is not an array');
        if (current === index) return;
        current++;
        continue;
      }
      for (let i = kids.size() - 1; i >= 0; i--) stack.push(kids.get(i));
    }
    throw new Error('page not found');
  }

  /**
   * pdf.js's Catalog.getAllPageDicts, which checkLastPage falls back to: whether walking every page
   * meets a bad entry. Other failures end the walk (or skip one kid) as they do there.
   */
  private walkMeetsBadEntry(pages: PDFDict, pagesRef: PDFObject | undefined): boolean {
    const queue = [{ node: pages, next: 0 }];
    const visited = new Set<string>();
    if (pagesRef instanceof PDFRef) visited.add(pagesRef.toString());
    try {
      while (queue.length > 0) {
        const item = queue.at(-1)!;
        const kids = this.get(item.node, 'Kids');
        if (!(kids instanceof PDFArray)) {
          this.get(item.node, 'Type');
          return false;
        }
        if (item.next >= kids.size()) {
          queue.pop();
          continue;
        }
        const kid = kids.get(item.next);
        let object: PDFObject | null | undefined = kid;
        if (kid instanceof PDFRef) {
          if (visited.has(kid.toString())) return false;
          visited.add(kid.toString());
          try {
            object = this.resolve(kid);
          } catch (error) {
            if (error instanceof BadEntry) throw error;
            item.next++;
            continue;
          }
        }
        if (!(object instanceof PDFDict)) return false;
        if (!this.isPage(object)) queue.push({ node: object, next: 0 });
        item.next++;
      }
    } catch (error) {
      return error instanceof BadEntry;
    }
    return false;
  }

  /** pdf.js's test for a page leaf: /Type /Page, or no /Kids. */
  private isPage(dict: PDFDict): boolean {
    return this.get(dict, 'Type') === PAGE || !dict.has(KIDS);
  }

  /** pdf.js's Dict.get: the value, fetched through the xref when it is a reference. */
  private get(dict: PDFDict, key: string): PDFObject | null | undefined {
    const value = dict.get(PDFName.of(key));
    return value instanceof PDFRef ? this.resolve(value) : value;
  }

  /** pdf.js's XRef.fetch: null for a free or missing entry; BadEntry when the entry leads elsewhere. */
  private resolve(ref: PDFRef): PDFObject | null {
    const key = ref.toString();
    let object = this.objects.get(key);
    if (object === undefined) {
      object = this.load(ref);
      this.objects.set(key, object);
      if (object instanceof PDFDict) this.ids.set(object, key);
    }
    return object;
  }

  private load(ref: PDFRef): PDFObject | null {
    const num = ref.objectNumber;
    const entry = this.entries.get(num);
    if (!entry || entry.free || !entry.offset) return null;
    if (entry.compressed) return this.fromObjectStream(num, entry);
    // fetchUncompressed: the generation and the `num gen obj` header must match.
    if (entry.gen !== ref.generationNumber) throw new BadEntry();
    const lexer = new Lexer(this.bytes, this.start + entry.offset);
    if (lexer.next() !== num || lexer.next() !== entry.gen || lexer.next() !== 'obj') throw new BadEntry();
    return PDFObjectParser.forBytes(this.bytes.subarray(lexer.pos), this.context).parseObject();
  }

  /** fetchCompressed: the object stream is itself fetched through the xref. */
  private fromObjectStream(num: number, entry: Entry): PDFObject {
    let stream = this.streams.get(entry.offset);
    if (!stream) {
      const object = this.resolve(PDFRef.of(entry.offset, 0));
      if (!(object instanceof PDFRawStream)) throw new Error('bad object stream');
      stream = readObjectStream(object);
      this.streams.set(entry.offset, stream);
    }
    // pdf.js trusts the stream's own list of numbers over the entry's index when they differ.
    const listed = stream.numbers.lastIndexOf(num);
    const offset = stream.offsets[listed >= 0 ? listed : entry.gen];
    if (offset === undefined) throw new BadEntry();
    return PDFObjectParser.forBytes(stream.data.subarray(stream.first + offset), this.context).parseObject();
  }

  /** pdf.js's search: the last `startxref` in the file; 0 when there is none or no number follows it. */
  private startXref(): number {
    const { bytes } = this;
    for (let i = bytes.length - STARTXREF.length; i >= this.start; i--) {
      if (STARTXREF.every((b, j) => bytes[i + j] === b)) {
        const value = new Lexer(bytes, i + STARTXREF.length).next();
        return Number.isInteger(value) ? (value as number) : 0;
      }
    }
    return 0;
  }
}

function readObjectStream(stream: PDFRawStream): ObjectStream {
  const first = stream.dict.lookup(PDFName.of('First'));
  const count = stream.dict.lookup(PDFName.of('N'));
  if (!(first instanceof PDFNumber) || !(count instanceof PDFNumber)) throw new Error('bad object stream');
  const data = decodePDFRawStream(stream).decode();
  const lexer = new Lexer(data, 0);
  const numbers: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < count.asNumber(); i++) {
    const num = lexer.next();
    const offset = lexer.next();
    if (!Number.isInteger(num) || !Number.isInteger(offset)) throw new Error('bad object stream');
    numbers.push(num as number);
    offsets.push(offset as number);
  }
  return { data, first: first.asNumber(), numbers, offsets };
}

const STARTXREF = [...'startxref'].map((c) => c.charCodeAt(0));
const HEADER = [...'%PDF-'].map((c) => c.charCodeAt(0));

/** pdf.js looks for `%PDF-` in the first 1024 bytes and counts offsets from it (0 if it is not there). */
function headerOffset(bytes: Uint8Array): number {
  const end = Math.min(1024, bytes.length - HEADER.length);
  for (let i = 0; i <= end; i++) {
    if (HEADER.every((b, j) => bytes[i + j] === b)) return i;
  }
  return 0;
}

const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMITERS = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const NUMERIC = new Set([...'+-.0123456789'].map((c) => c.charCodeAt(0)));

/** Just enough of a PDF lexer for xref tables and object headers: numbers and bare keywords. */
class Lexer {
  constructor(
    private readonly bytes: Uint8Array,
    public pos: number,
  ) {}

  /** The next number or keyword; undefined at a delimiter or the end of the data. */
  next(): number | string | undefined {
    const { bytes } = this;
    for (;;) {
      while (this.pos < bytes.length && WHITESPACE.has(bytes[this.pos]!)) this.pos++;
      if (bytes[this.pos] !== 0x25) break; // %: a comment runs to the end of the line
      while (this.pos < bytes.length && bytes[this.pos] !== 0x0a && bytes[this.pos] !== 0x0d) this.pos++;
    }
    const start = this.pos;
    const first = bytes[start];
    if (first === undefined || DELIMITERS.has(first)) return undefined;
    if (NUMERIC.has(first)) {
      while (this.pos < bytes.length && NUMERIC.has(bytes[this.pos]!)) this.pos++;
      const value = Number(this.text(start));
      return Number.isNaN(value) ? undefined : value;
    }
    while (
      this.pos < bytes.length &&
      !WHITESPACE.has(bytes[this.pos]!) &&
      !DELIMITERS.has(bytes[this.pos]!)
    ) {
      this.pos++;
    }
    return this.text(start);
  }

  /** The token from `start` to here. Tokens we look for are short; a long run (binary data) never matches. */
  private text(start: number): string {
    return String.fromCharCode(...this.bytes.subarray(start, Math.min(this.pos, start + 32)));
  }
}
