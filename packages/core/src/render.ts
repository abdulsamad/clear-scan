import { type PDFDocument, PDFName, PDFNumber, PDFStream } from 'pdf-lib';
import { AnnotationMode, type PDFDocumentProxy } from 'pdfjs-dist';
import type { PixelImage } from './skew';

/** Resolution pages are read at, unless their scan is coarser (see readingDpi). */
export const TARGET_DPI = 300;
/** A scan coarser than this is read enlarged by a whole factor: its letters are too small to read as they are. */
const MIN_READING_DPI = 150;
/** An image this coarse, stretched over the page, is a background or a thumbnail, not a scan. */
const MAX_BACKGROUND_DPI = 72;

/**
 * The resolution to read a page at (ADR 38). A scanned page is read at its scan's own resolution,
 * pixel for pixel: drawing a 200 dpi scan at 300 dpi makes pdf.js enlarge it, smoothed or blocky
 * depending on the screen it runs on, and either way Tesseract reads it worse (benchmark CER 0.74%
 * at 200 dpi against 2.88% blocky and 12.7% smoothed at 300). A scan coarser than 150 dpi is enlarged
 * by the smallest whole factor that reaches it (75 dpi read at 150, 100 at 200). Other pages, and
 * scans of 300 dpi or finer, are read at 300 dpi.
 */
export function readingDpi(scanDpi: number | null): number {
  if (scanDpi === null || scanDpi >= TARGET_DPI || scanDpi <= MAX_BACKGROUND_DPI) return TARGET_DPI;
  return scanDpi * Math.ceil(MIN_READING_DPI / scanDpi);
}

/**
 * What is read from a page (drawn for OCR, and counted by classify): its content and annotations, but
 * not its form fields (ADR 26). The fields stay in the output, still fillable: text read from their
 * current values would go stale once someone edits them, and duplicates them in search. In this mode
 * pdf.js leaves every widget but signatures off the canvas (its viewer draws them as HTML instead).
 */
export const READ_ANNOTATIONS = AnnotationMode.ENABLE_FORMS;
/** Keep very large pages under browser canvas limits. */
const MAX_PIXELS = 50e6;
/**
 * Longest side of a rendered page. Tesseract refuses an image with a side over 32767 pixels (its
 * coordinates are 16-bit: "Image too large") and then fails the job, so a long receipt or strip is
 * rendered below 300 dpi instead. Canvases allow more: 65535 a side in Chromium and Firefox, no side
 * limit found in WebKit (measured 2026-11). Their area limits (16384 x 16384 in Chromium and WebKit)
 * are well above MAX_PIXELS.
 */
const MAX_SIDE = 32767;
/** Every WebKit canvas up to this size works (iOS's limit; desktop Safari allows more). */
const WEBKIT_SAFE_CANVAS_PIXELS = 4096 * 4096;

/** Supplies a drawing surface. In the browser: `(w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })`. */
export type CanvasFactory = (width: number, height: number) => HTMLCanvasElement;

/**
 * Whether pdf.js may turn page images into ImageBitmaps in its worker (its default, pdf.js's
 * `isOffscreenCanvasSupported`). WebKit keeps those bitmaps alive (~15 MB per scanned page, even
 * after `destroy()`), so there images should come as plain pixel data instead. But without bitmaps
 * pdf.js no longer shrinks images too big for a canvas: it draws them through a canvas of their full
 * size, which then stays blank. A WebKit document with such an image keeps bitmaps, and their memory.
 */
export function allowImageBitmaps(doc: PDFDocument, createCanvas: CanvasFactory): boolean {
  if (globalThis.navigator?.vendor !== 'Apple Computer, Inc.') return true; // every WebKit browser
  const largest = largestImage(doc);
  if (!largest || largest.width * largest.height <= WEBKIT_SAFE_CANVAS_PIXELS) return false;
  return !canvasWorks(createCanvas, largest.width, largest.height);
}

/** The image XObject with the most pixels (inline images are small by design and not counted). */
function largestImage(doc: PDFDocument): { width: number; height: number } | null {
  let largest: { width: number; height: number } | null = null;
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFStream)) continue;
    if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
    const width = object.dict.lookup(PDFName.of('Width'));
    const height = object.dict.lookup(PDFName.of('Height'));
    if (!(width instanceof PDFNumber) || !(height instanceof PDFNumber)) continue;
    const image = { width: width.asNumber(), height: height.asNumber() };
    if (!largest || image.width * image.height > largest.width * largest.height) largest = image;
  }
  return largest;
}

/** Draw one pixel in the far corner and read it back, as pdf.js does to find canvas limits. */
function canvasWorks(createCanvas: CanvasFactory, width: number, height: number): boolean {
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) return false;
    context.fillRect(width - 1, height - 1, 1, 1);
    return context.getImageData(width - 1, height - 1, 1, 1).data[3] !== 0;
  } catch {
    return false;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0; // release the bitmap now
    }
  }
}

export interface RenderedPage {
  /**
   * Plain RGB (PPM) image bytes: no alpha channel for Leptonica to trip over, and no PNG encoding
   * cost. Bytes, not a Blob: a capped page is up to ~150 MB, and WebKit cannot read a Blob that big
   * back ("File could not be read!"), which Tesseract.js would do before posting it to its worker.
   */
  image: ArrayBuffer;
  /** The resolution it was drawn at, rounded: `dpi` unless a cap below lowered it. */
  dpi: number;
}

/** Draw a page for reading at `dpi` (see readingDpi), or lower if the page is too big for that. */
export async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  createCanvas: CanvasFactory,
  dpi = TARGET_DPI,
): Promise<RenderedPage> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  // Not rounded: a scan's pixels then land on the canvas's one for one (when it starts on a whole pixel).
  let scale = dpi / 72;
  const pixels = base.width * base.height * scale * scale;
  if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
  // Half a pixel to spare: the canvas side is the viewport's rounded up, and the product can land a
  // hair over a whole number.
  scale = Math.min(scale, (MAX_SIDE - 0.5) / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  // 'print' intent: pdf.js then skips requestAnimationFrame, which pauses in background tabs. It
  // would instead run the whole page in one go; onContinue lets input and paint in between its
  // ~15 ms drawing chunks, so the page stays responsive while pages render.
  const task = page.render({ canvas, viewport, intent: 'print', annotationMode: READ_ANNOTATIONS });
  task.onContinue = (next: () => void) => void yieldToMain().then(next);
  await task.promise;
  page.cleanup();
  const image = await toPPM(canvas);
  canvas.width = 0;
  canvas.height = 0; // release the bitmap now
  return { image, dpi: Math.round(scale * 72) };
}

/**
 * A JPEG of a page for people to look at (thumbnails, the comparison), `pixelWidth` wide, or as wide as
 * a canvas that works in every browser allows: the comparison asks for more as it is zoomed (ADR 67).
 * JPEG rather than a canvas, so hundreds of thumbnails stay a few KB each.
 */
export async function renderPreview(
  doc: PDFDocumentProxy,
  pageNumber: number,
  pixelWidth: number,
  createCanvas: CanvasFactory,
): Promise<Blob> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  // A little under the limit: the canvas's sides are rounded up.
  const largest = Math.sqrt((0.99 * WEBKIT_SAFE_CANVAS_PIXELS) / (base.width * base.height));
  const viewport = page.getViewport({ scale: Math.min(pixelWidth / base.width, largest) });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    // 'print' and onContinue for the same reasons as renderPage: no requestAnimationFrame, and the
    // page stays responsive while thumbnails draw.
    const task = page.render({ canvas, viewport, intent: 'print' });
    task.onContinue = (next: () => void) => void yieldToMain().then(next);
    await task.promise;
    page.cleanup();
    return await toJpeg(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0; // release the bitmap now
  }
}

const JPEG = ['image/jpeg', 0.82] as const;
/** How long toBlob may take before the image is encoded without it. It mostly takes under 150 ms. */
const ENCODE_WAIT_MS = 500;

/**
 * Chromium's toBlob encodes in the main thread's idle time and, when a busy machine leaves none, only
 * after 1 or 6.7 seconds (measured), with every page waiting its turn behind it. toDataURL doesn't wait,
 * but holds up the page while it encodes, so it is only for then.
 */
function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => {
      const [head, base64] = canvas.toDataURL(...JPEG).split(',');
      if (!base64 || !head?.startsWith('data:image/jpeg')) return; // toBlob will say so
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      resolve(new Blob([bytes], { type: 'image/jpeg' }));
    }, ENCODE_WAIT_MS);
    canvas.toBlob(
      (blob) => {
        clearTimeout(late);
        if (blob) resolve(blob);
        else reject(new Error('Could not encode the page image'));
      },
      ...JPEG,
    );
  });
}

/** Rows read and converted per step; a 300 dpi letter page is about 13 steps of a few ms each. */
export const BAND_ROWS = 256;

async function toPPM(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  const { out, offset } = ppm(canvas.width, canvas.height);
  await readRgb(canvas, out, offset);
  return out.buffer;
}

/**
 * A canvas's pixels as RGB triples, written into `out` from `offset`. In bands rather than one
 * getImageData of the whole canvas (~100 ms at 300 dpi), yielding between them; the bytes are the same.
 */
export async function readRgb(canvas: HTMLCanvasElement, out: Uint8Array, offset = 0): Promise<void> {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is not available');
  for (let y = 0, d = offset; y < height; y += BAND_ROWS) {
    const rgba = context.getImageData(0, y, width, Math.min(BAND_ROWS, height - y)).data;
    for (let s = 0; s < rgba.length; s += 4, d += 3) {
      out[d] = rgba[s] ?? 0;
      out[d + 1] = rgba[s + 1] ?? 0;
      out[d + 2] = rgba[s + 2] ?? 0;
    }
    await yieldToMain();
  }
}

/** The pixels of an image made by `renderPage`, to measure it (ADR 16); null for other bytes. */
export function renderedPixels(image: ArrayBuffer): PixelImage | null {
  const bytes = new Uint8Array(image);
  // The header toPPM writes: "P6\n<width> <height>\n255\n".
  const header = /^P6\n(\d+) (\d+)\n255\n/.exec(new TextDecoder().decode(bytes.subarray(0, 32)));
  if (!header) return null;
  const [text, width, height] = header;
  return { width: Number(width), height: Number(height), channels: 3, data: bytes.subarray(text.length) };
}

/** Quarter turns a page image can be read in (ADR 7), clockwise like a page's /Rotate. */
export type Rotation = 0 | 90 | 180 | 270;

/**
 * An image made by `renderPage`, turned `degrees` clockwise, as the same page with that much more
 * /Rotate would render. Yields to the browser between bands of rows, as rendering does.
 */
export async function turnImage(image: ArrayBuffer, degrees: Exclude<Rotation, 0>): Promise<ArrayBuffer> {
  const { width: w, height: h, data } = pixelsOf(image);
  const [width, height] = degrees === 180 ? [w, h] : [h, w];
  const { out, offset } = ppm(width, height);
  // Where source pixel (x, y) lands: offset + start + x * across + y * down, in bytes.
  const layout: Record<typeof degrees, [number, number, number]> = {
    90: [(h - 1) * 3, width * 3, -3],
    180: [((h - 1) * width + w - 1) * 3, -3, -width * 3],
    270: [(w - 1) * width * 3, -width * 3, 3],
  };
  const [start, across, down] = layout[degrees];
  for (let y = 0, s = 0; y < h; y++) {
    for (let x = 0, d = offset + start + y * down; x < w; x++, s += 3, d += across) {
      out[d] = data[s] ?? 0;
      out[d + 1] = data[s + 1] ?? 0;
      out[d + 2] = data[s + 2] ?? 0;
    }
    if (y % BAND_ROWS === BAND_ROWS - 1) await yieldToMain();
  }
  return out.buffer;
}

/** An image made by `renderPage` at half its resolution (each pixel the mean of a 2 x 2 block). */
export async function halveImage(image: ArrayBuffer): Promise<ArrayBuffer> {
  const { width: w, height: h, data } = pixelsOf(image);
  const [width, height] = [Math.floor(w / 2), Math.floor(h / 2)];
  const { out, offset } = ppm(width, height);
  for (let y = 0, d = offset; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const top = (2 * y * w + 2 * x) * 3;
      const bottom = top + w * 3;
      for (let c = 0; c < 3; c++, d++) {
        const sum =
          (data[top + c] ?? 0) +
          (data[top + 3 + c] ?? 0) +
          (data[bottom + c] ?? 0) +
          (data[bottom + 3 + c] ?? 0);
        out[d] = (sum + 2) >> 2;
      }
    }
    if (y % BAND_ROWS === BAND_ROWS - 1) await yieldToMain();
  }
  return out.buffer;
}

function pixelsOf(image: ArrayBuffer): PixelImage {
  const pixels = renderedPixels(image);
  if (!pixels) throw new Error('Not a rendered page image');
  return pixels;
}

/** An empty PPM image of this size, and where its pixels start. */
function ppm(width: number, height: number): { out: Uint8Array<ArrayBuffer>; offset: number } {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * 3);
  out.set(header);
  return { out, offset: header.length };
}

/**
 * Give the browser a turn (input, paint) before continuing. A MessageChannel round trip rather than
 * setTimeout, which hidden tabs throttle to as little as once a minute.
 */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
