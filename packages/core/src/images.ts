// Photos and scans saved as images, made into one PDF that the pipeline then reads like any other
// (ADR 50). Each image keeps its own pixels where the PDF format allows: a JPEG is embedded as it is,
// and so is a PNG's compressed data where it has no transparency. Only what PDF can't hold as it is
// (WebP, unusual JPEGs and PNGs) is decoded by the browser, drawn over white and stored losslessly
// from its pixels.

import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  PDFHexString,
  type PDFRef,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import { OcrError } from './open';
import { BAND_ROWS, type CanvasFactory, readRgb } from './render';

/** One image as added: its name (for messages only) and its bytes. */
export interface ImageFile {
  name: string;
  bytes: Uint8Array;
}

/** An image's pixels, decoded upright and without transparency: `width * height` RGB triples. */
export interface DecodedImage {
  width: number;
  height: number;
  rgb: Uint8Array;
}

export interface ImagesToPdfOptions {
  /** Used by the default `decode` (the browser's own decoder). */
  createCanvas?: CanvasFactory;
  /**
   * Decodes an image PDF can't hold as it is (WebP, a PNG with transparency, 16-bit samples or
   * interlacing, or a JPEG pdf-lib can't embed), the right way up. Defaults to the browser's decoder;
   * tests supply their own.
   */
  decode?: (bytes: Uint8Array) => Promise<DecodedImage>;
  /** Called after each image is added to the PDF. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** The kinds of image read: those every supported browser decodes, told apart by their first bytes. */
export type ImageKind = 'jpeg' | 'png' | 'webp';

/**
 * Resolution assumed for an image that doesn't record a believable one. 300 dpi is what scanners
 * default to and what pages are read at (ADR 38), so such an image is read pixel for pixel.
 */
export const DEFAULT_IMAGE_DPI = 300;
/**
 * A recorded resolution at or below this is not a scan's: 72 dpi is what phones and editors write
 * when they know nothing, and pages this coarse would be read as backgrounds (ADR 38).
 */
const MIN_RECORDED_DPI = 72;
/** Above this a recorded resolution is a mistake, not a scanner (which tops out near 4800 dpi). */
const MAX_RECORDED_DPI = 4800;
/** Largest page side Acrobat and other readers accept, in points (200 inches). */
const MAX_PAGE_SIDE = 14400;

/** What kind of image `bytes` hold, from their signature; null if none of the kinds read. */
export function imageKind(bytes: Uint8Array): ImageKind | null {
  const at = (offset: number, text: string) =>
    [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x89 && at(1, 'PNG\r\n\x1a\n')) return 'png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  return null;
}

/** Facts read from an image's own headers. */
export interface ImageInfo {
  /** EXIF orientation 1-8: how the stored pixels are turned or mirrored to be seen upright. */
  orientation: number;
  /** Recorded resolution across and down, in dots per inch; null if none is recorded or believable. */
  dpi: { x: number; y: number } | null;
}

const believable = (x: number, y: number) =>
  [x, y].every((dpi) => Number.isFinite(dpi) && dpi > MIN_RECORDED_DPI && dpi <= MAX_RECORDED_DPI);

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/**
 * One of a JPEG's segments: its marker, where it starts and ends in the file, and its contents. A scan
 * (SOS) ends where its entropy-coded data does; the end of the image (EOI) has no contents.
 */
interface JpegSegment {
  marker: number;
  start: number;
  end: number;
  data: Uint8Array;
}

const SOS = 0xda;
const EOI = 0xd9;
/** Restart markers, which sit inside a scan's entropy-coded data. */
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

/**
 * A JPEG's segments in order, through its scans to EOI, which is the last one when the file is whole.
 * Stops early at anything malformed.
 */
function* jpegSegments(bytes: Uint8Array): Generator<JpegSegment> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 2 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at++; // a fill byte
      continue;
    }
    if (marker === EOI) {
      yield { marker, start: at, end: at + 2, data: bytes.subarray(at + 2, at + 2) };
      return;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2; // markers without a length
      continue;
    }
    if (at + 4 > bytes.length) return;
    const length = view.getUint16(at + 2);
    if (length < 2) return;
    let end = at + 2 + length;
    const data = bytes.subarray(at + 4, Math.min(end, bytes.length));
    if (marker === SOS) {
      // The entropy-coded data runs to the next marker that isn't a restart (0xff 0x00 is a 0xff byte).
      while (end + 1 < bytes.length) {
        const next = bytes[end + 1] ?? 0;
        if (bytes[end] === 0xff && next !== 0 && !isRestart(next)) break;
        end++;
      }
      if (end + 1 >= bytes.length) return; // the file ends inside the scan
    }
    yield { marker, start: at, end, data };
    at = end;
  }
}

/**
 * Whether a segment can go: anything a decoder doesn't need, so nothing about where, when and with
 * what a photo was taken stays in a document. That is every APPn and comment, among them EXIF and XMP
 * (location, camera, a thumbnail that can still show what was cropped out), IPTC and MPF (other
 * images in the file), but for JFIF without a thumbnail, ICC profiles and Adobe's colour transform,
 * which decoders read.
 */
function isMetadata({ marker, data }: JpegSegment): boolean {
  if (marker === 0xe0) return !(ascii(data, 0, 5) === 'JFIF\0' && !data[12] && !data[13]);
  if (marker === 0xe2) return ascii(data, 0, 12) !== 'ICC_PROFILE\0';
  if (marker === 0xee) return ascii(data, 0, 5) !== 'Adobe';
  return marker === 0xfe || (marker >= 0xe1 && marker <= 0xef);
}

/**
 * A JPEG rebuilt without its metadata (`isMetadata`), between scans too, and without anything after
 * its end (some phones put a video there); the image data stays byte for byte. Throws for a JPEG that
 * can't be followed to its end, which is then decoded instead, keeping only its pixels.
 */
export function withoutMetadata(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  let whole = false;
  for (const segment of jpegSegments(bytes)) {
    if (!isMetadata(segment)) parts.push(bytes.subarray(segment.start, segment.end));
    whole = segment.marker === EOI;
  }
  if (!whole) throw new Error('The JPEG ends before its end-of-image marker');
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  if (length === bytes.length) return bytes; // nothing left out
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * A JPEG's orientation and resolution: from EXIF (phones) and JFIF's density (scanners). Segments are
 * read up to the start of the image data; anything malformed reads as unknown.
 */
export function jpegInfo(bytes: Uint8Array): ImageInfo {
  let orientation = 1;
  let jfif: ImageInfo['dpi'] = null;
  let exif: ImageInfo['dpi'] = null;
  for (const { marker, data: segment } of jpegSegments(bytes)) {
    if (marker === SOS) break; // metadata comes before the image data
    if (marker === 0xe0 && ascii(segment, 0, 5) === 'JFIF\0' && segment.length >= 12) {
      const perInch = segment[7] === 1 ? 1 : segment[7] === 2 ? 2.54 : 0; // 0: only an aspect ratio
      const x = ((segment[8] ?? 0) * 256 + (segment[9] ?? 0)) * perInch;
      const y = ((segment[10] ?? 0) * 256 + (segment[11] ?? 0)) * perInch;
      if (believable(x, y)) jfif = { x, y };
    } else if (marker === 0xe1 && ascii(segment, 0, 6) === 'Exif\0\0') {
      const tiff = readTiff(segment.subarray(6));
      orientation = tiff.orientation;
      exif = tiff.dpi;
    }
  }
  // JFIF's density first: scanners write it, and some leave a placeholder resolution in EXIF beside it.
  return { orientation, dpi: jfif ?? exif };
}

/** Orientation and resolution from the first directory of EXIF's TIFF structure. */
function readTiff(tiff: Uint8Array): ImageInfo {
  let orientation = 1;
  let dpi: ImageInfo['dpi'] = null;
  try {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const order = ascii(tiff, 0, 2);
    const little = order === 'II';
    if ((!little && order !== 'MM') || view.getUint16(2, little) !== 42) return { orientation, dpi };
    const ifd = view.getUint32(4, little);
    let x = NaN;
    let y = NaN;
    let unit = 2; // inches, TIFF's default
    const rational = (entry: number) => {
      const offset = view.getUint32(entry + 8, little);
      const denominator = view.getUint32(offset + 4, little);
      return denominator ? view.getUint32(offset, little) / denominator : NaN;
    };
    for (let i = 0, count = view.getUint16(ifd, little); i < count; i++) {
      const entry = ifd + 2 + i * 12;
      const tag = view.getUint16(entry, little);
      if (tag === 0x0112) {
        const value = view.getUint16(entry + 8, little);
        if (value >= 1 && value <= 8) orientation = value;
      } else if (tag === 0x011a) x = rational(entry);
      else if (tag === 0x011b) y = rational(entry);
      else if (tag === 0x0128) unit = view.getUint16(entry + 8, little);
    }
    const perInch = unit === 2 ? 1 : unit === 3 ? 2.54 : 0;
    if (perInch && believable(x * perInch, y * perInch)) dpi = { x: x * perInch, y: y * perInch };
  } catch {
    // Cut short, or pointing past its end: what was read so far stands.
  }
  return { orientation, dpi };
}

/** A PNG's header, palette and image data, and its recorded resolution. */
export interface Png {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlaced: boolean;
  palette: Uint8Array | null;
  /** Has a tRNS chunk: some colour or palette entry is transparent. */
  transparent: boolean;
  /** The IDAT chunks joined, still compressed as the file has them. */
  data: Uint8Array;
  dpi: ImageInfo['dpi'];
}

/** Read a PNG's chunks; null if it is cut short or not a PNG. CRCs are not checked. */
export function readPng(bytes: Uint8Array): Png | null {
  if (imageKind(bytes) !== 'png') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let header: Pick<Png, 'width' | 'height' | 'bitDepth' | 'colorType' | 'interlaced'> | null = null;
  let palette: Uint8Array | null = null;
  let transparent = false;
  let dpi: Png['dpi'] = null;
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4, 4);
    const start = at + 8;
    if (start + length > bytes.length) return null;
    const chunk = bytes.subarray(start, start + length);
    if (type === 'IHDR' && length >= 13) {
      header = {
        width: view.getUint32(start),
        height: view.getUint32(start + 4),
        bitDepth: chunk[8] ?? 0,
        colorType: chunk[9] ?? 0,
        interlaced: chunk[12] === 1,
      };
    } else if (type === 'PLTE') palette = chunk;
    else if (type === 'tRNS') transparent = true;
    else if (type === 'pHYs' && length >= 9 && chunk[8] === 1) {
      const x = view.getUint32(start) * 0.0254; // pixels per metre
      const y = view.getUint32(start + 4) * 0.0254;
      if (believable(x, y)) dpi = { x, y };
    } else if (type === 'IDAT') parts.push(chunk);
    else if (type === 'IEND') break;
    at = start + length + 4; // and the CRC
  }
  if (!header || !parts.length) return null;
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.length;
  }
  return { ...header, palette, transparent, data, dpi };
}

/** A PDF transformation matrix [a b c d e f]. */
export type Matrix = [number, number, number, number, number, number];

/**
 * The matrix that draws an image upright over a `width` x `height` point page (both as seen), for its
 * EXIF orientation. It maps the image's unit square onto the page; PDF puts the image's first row at
 * the top of that square. Orientations 5-8 lay the stored rows down the page instead of across.
 */
export function orientationMatrix(orientation: number, width: number, height: number): Matrix {
  const [w, h] = [width, height];
  switch (orientation) {
    case 2: // mirrored left to right
      return [-w, 0, 0, h, w, 0];
    case 3: // upside down
      return [-w, 0, 0, -h, w, h];
    case 4: // mirrored top to bottom
      return [w, 0, 0, -h, 0, h];
    case 5: // mirrored along the diagonal from the top left
      return [0, -h, -w, 0, w, h];
    case 6: // to be turned 90 degrees clockwise (a phone held upright)
      return [0, -h, w, 0, 0, h];
    case 7: // mirrored along the other diagonal
      return [0, h, w, 0, 0, 0];
    case 8: // to be turned 90 degrees counter-clockwise
      return [0, h, -w, 0, w, 0];
    default:
      return [w, 0, 0, h, 0, 0];
  }
}

/**
 * The page, in points as seen, for an image of `pixels` (as stored) with this orientation: its size at
 * the resolution it records, else at DEFAULT_IMAGE_DPI. Kept within the 200-inch side readers accept.
 */
export function pageSize(
  pixels: { width: number; height: number },
  orientation: number,
  dpi: ImageInfo['dpi'],
): { width: number; height: number } {
  const { x, y } = dpi ?? { x: DEFAULT_IMAGE_DPI, y: DEFAULT_IMAGE_DPI };
  const shrink = Math.min(1, MAX_PAGE_SIDE / Math.max((pixels.width * 72) / x, (pixels.height * 72) / y));
  const width = ((pixels.width * 72) / x) * shrink;
  const height = ((pixels.height * 72) / y) * shrink;
  return orientation >= 5 ? { width: height, height: width } : { width, height };
}

/**
 * One PDF of `images`, a page each in the order given, each image drawn upright over its whole page.
 * Saved without dates or a producer, so the same images always make the same bytes: that is what lets
 * an interrupted job resume when they are added again (ADR 4).
 */
export async function imagesToPdf(
  images: readonly ImageFile[],
  options: ImagesToPdfOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const decode = options.decode ?? ((bytes: Uint8Array) => decodeInBrowser(bytes, options.createCanvas));
  for (const [index, image] of images.entries()) {
    options.signal?.throwIfAborted();
    let placed: Placed;
    try {
      placed = await embed(doc, image.bytes, decode);
    } catch (error) {
      throw new OcrError(
        `${image.name} can't be read: it may be damaged, or not really a JPG, PNG or WebP. Save a new copy of it as JPG or PNG, or add the other images again without it.`,
        'unreadable',
        { cause: error },
      );
    }
    const size = pageSize(placed, placed.orientation, placed.dpi);
    const page = doc.addPage([size.width, size.height]);
    const name = page.node.newXObject('Image', placed.ref);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(...orientationMatrix(placed.orientation, size.width, size.height)),
      drawObject(name),
      popGraphicsState(),
    );
    options.onProgress?.(index + 1, images.length);
  }
  options.signal?.throwIfAborted();
  return doc.save();
}

interface Placed extends ImageInfo {
  ref: PDFRef;
  /** Pixels as stored, before any turn. */
  width: number;
  height: number;
}

/** Embed one image as the PDF can best keep it (see the top of this file). */
async function embed(
  doc: PDFDocument,
  bytes: Uint8Array,
  decode: (bytes: Uint8Array) => Promise<DecodedImage>,
): Promise<Placed> {
  const kind = imageKind(bytes);
  if (!kind) throw new Error('Not a JPEG, PNG or WebP image');
  let dpi: ImageInfo['dpi'] = null;
  if (kind === 'jpeg') {
    const info = jpegInfo(bytes);
    dpi = info.dpi;
    try {
      // The JPEG's own image data, as it is: not decoded or compressed again. Its metadata goes: the
      // orientation is applied by the page's drawing, and the rest (location, camera) has no place
      // in a document. One that can't be followed to its end is decoded below, so nothing stays.
      const image = await doc.embedJpg(withoutMetadata(bytes));
      await image.embed(); // now, so an image pdf-lib can't take falls back here rather than failing the save
      return { ref: image.ref, width: image.width, height: image.height, ...info };
    } catch {
      // decoded below
    }
  } else if (kind === 'png') {
    const png = readPng(bytes);
    dpi = png?.dpi ?? null;
    const kept = png && keepPng(doc, png);
    if (kept) return kept;
    // Transparency, 16-bit samples or interlacing: decoded below, by the browser away from the page.
    // Not pdf-lib's embedPng, which decodes in JavaScript: a second or more for a large photo, with
    // the page frozen meanwhile.
  }
  const decoded = await decode(bytes);
  const ref = doc.context.register(
    doc.context.stream(await deflate(decoded.rgb), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: decoded.width,
      Height: decoded.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      Filter: 'FlateDecode',
    }),
  );
  // Decoded upright already: the browser applies a JPEG's EXIF orientation itself.
  return { ref, width: decoded.width, height: decoded.height, orientation: 1, dpi };
}

/**
 * A PNG without transparency, at up to 8 bits a sample, is kept as it is: PDF reads PNG's compressed
 * data with its row filters (Predictor 15), so nothing is decoded or compressed again. Null for others.
 */
function keepPng(doc: PDFDocument, png: Png): Placed | null {
  const { width, height, bitDepth, colorType, palette } = png;
  if (png.interlaced || png.transparent || bitDepth > 8 || !width || !height) return null;
  let colorSpace: string | (string | number | PDFHexString)[];
  let colors: number;
  if (colorType === 0) [colorSpace, colors] = ['DeviceGray', 1];
  else if (colorType === 2 && bitDepth === 8) [colorSpace, colors] = ['DeviceRGB', 3];
  else if (colorType === 3 && palette && palette.length >= 3) {
    const entries = Math.min(Math.floor(palette.length / 3), 2 ** bitDepth);
    const hex = [...palette.subarray(0, entries * 3)].map((b) => b.toString(16).padStart(2, '0')).join('');
    [colorSpace, colors] = [['Indexed', 'DeviceRGB', entries - 1, PDFHexString.of(hex)], 1];
  } else return null;
  const ref = doc.context.register(
    doc.context.stream(png.data, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      ColorSpace: colorSpace,
      BitsPerComponent: bitDepth,
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: colors, BitsPerComponent: bitDepth, Columns: width },
    }),
  );
  return { ref, width, height, orientation: 1, dpi: png.dpi };
}

/** zlib-compress with the platform's CompressionStream: the format PDF's FlateDecode reads. */
async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const compressed = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

/**
 * Decode with the browser, upright as EXIF says (`imageOrientation: 'from-image'`) and drawn over white,
 * so transparent parts read as paper.
 */
async function decodeInBrowser(bytes: Uint8Array, createCanvas?: CanvasFactory): Promise<DecodedImage> {
  if (!createCanvas) throw new Error('No canvas to decode images with');
  const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
    imageOrientation: 'from-image',
  });
  const { width, height } = bitmap;
  // Drawn a band of rows at a time through a canvas that size: one the whole image's size can be over
  // what WebKit allows (4096 x 4096 on iOS), and then draws nothing, without an error.
  const canvas = createCanvas(width, Math.min(BAND_ROWS, height));
  try {
    const rgb = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += BAND_ROWS) {
      const rows = Math.min(BAND_ROWS, height - y);
      if (canvas.height !== rows) canvas.height = rows; // the last band
      const context = canvas.getContext('2d');
      if (!context) throw new Error('2D canvas is not available');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, rows);
      context.drawImage(bitmap, 0, y, width, rows, 0, 0, width, rows);
      await readRgb(canvas, rgb, y * width * 3); // and gives the page a turn
    }
    return { width, height, rgb };
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0; // release its memory now
  }
}
