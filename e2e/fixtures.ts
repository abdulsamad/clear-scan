// Builds synthetic "scanned" PDFs for tests: text is rasterised to an image (so it must be OCR'd),
// and each page carries a deliberately wrong invisible text layer - like a bad OCR from a scanner -
// both directly in the page and inside a Form XObject.

import type { Page } from '@playwright/test';
import {
  beginText,
  degrees,
  endText,
  moveText,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  StandardFonts,
  setFontAndSize,
  setTextRenderingMode,
  showText,
  TextRenderingMode,
} from 'pdf-lib';

export interface FixturePage {
  lines: string[];
  /** /Rotate value; the image is drawn so the page still displays upright. */
  rotate?: 0 | 90 | 180 | 270;
  /** Tilt of the text in degrees, counter-clockwise around the page centre (a crooked scan). */
  skew?: number;
  /**
   * The page as scanned shows its text turned this many degrees counter-clockwise (a page fed
   * sideways or upside down), with no /Rotate to put it right: what `rotate` corrects, left as is.
   */
  turned?: 90 | 180 | 270;
  /** CSS font list for the text (Georgia otherwise), and its direction: right-to-left lines end at the right margin. */
  font?: string;
  direction?: 'ltr' | 'rtl';
  /** Only the scan: no old invisible text layer, so the page has no text at all. */
  imageOnly?: boolean;
  /** CSS colour of the text (black otherwise): a light grey is faint print (ADR 57). */
  ink?: string;
}

/** Wrong text the old, bad OCR layer contains. It must be gone from the output. */
export const OLD_PAGE_TEXT = 'Qzx0ldGarbagePageLayer';
export const OLD_FORM_TEXT = 'Qzx0ldGarbageFormLayer';

const PAGE = { width: 612, height: 792 };

/**
 * Rasterise lines of text in the browser and return PNG bytes (200 dpi, `ink` on white). Line i's
 * baseline starts at (72, 100 + 32 i) points from the top-left, before any `skew` turns it.
 */
async function renderTextImage(
  page: Page,
  lines: string[],
  skew = 0,
  font = 'Georgia, "Times New Roman", serif',
  direction: 'ltr' | 'rtl' = 'ltr',
  ink = '#000',
): Promise<Uint8Array> {
  const base64 = await page.evaluate(
    async ([textLines, skewDeg, family, dir, colour]) => {
      const scale = 200 / 72;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(612 * scale);
      canvas.height = Math.round(792 * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // Canvas y points down, so a negative angle turns the text counter-clockwise as displayed.
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((-skewDeg * Math.PI) / 180);
      ctx.translate(-canvas.width / 2, -canvas.height / 2);
      ctx.fillStyle = colour;
      ctx.font = `${Math.round(16 * scale)}px ${family}`;
      await document.fonts.load(ctx.font, textLines.join(''));
      ctx.direction = dir;
      ctx.textAlign = dir === 'rtl' ? 'right' : 'left';
      const x = dir === 'rtl' ? 612 - 72 : 72;
      for (const [i, line] of textLines.entries()) ctx.fillText(line, x * scale, (100 + i * 32) * scale);
      const blob = await new Promise<Blob>((resolve) =>
        canvas.toBlob((b) => resolve(b as Blob), 'image/png'),
      );
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    },
    [lines, skew, font, direction, ink] as const,
  );
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

function drawInvisibleText(page: PDFPage, font: PDFFont, text: string, y: number): void {
  const key = page.node.newFontDictionary(font.name, font.ref);
  page.pushOperators(
    pushGraphicsState(),
    beginText(),
    setFontAndSize(key, 14),
    setTextRenderingMode(TextRenderingMode.Invisible),
    moveText(72, y),
    showText(font.encodeText(text)),
    endText(),
    popGraphicsState(),
  );
}

export async function makeScannedPdf(browserPage: Page, pages: FixturePage[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // A one-page PDF whose only content is invisible text; drawing it embeds it as a Form XObject.
  const formSource = await PDFDocument.create();
  const formFont = await formSource.embedFont(StandardFonts.Helvetica);
  drawInvisibleText(formSource.addPage([PAGE.width, PAGE.height]), formFont, OLD_FORM_TEXT, 300);
  const [form] = await doc.embedPdf(await formSource.save());
  if (!form) throw new Error('form fixture failed');

  const images = new Map<string, PDFImage>();
  for (const spec of pages) {
    const rotate = spec.rotate ?? spec.turned ?? 0;
    const quarter = rotate % 180 !== 0;
    const page = doc.addPage(quarter ? [PAGE.height, PAGE.width] : [PAGE.width, PAGE.height]);
    page.setRotation(degrees(spec.rotate ?? 0));
    // Pages with the same text share one rendered image (keeps big fixtures quick to build).
    const key = `${spec.skew ?? 0}\n${spec.font}\n${spec.direction}\n${spec.ink}\n${spec.lines.join('\n')}`;
    let image = images.get(key);
    if (!image) {
      image = await doc.embedPng(
        await renderTextImage(browserPage, spec.lines, spec.skew, spec.font, spec.direction, spec.ink),
      );
      images.set(key, image);
    }
    // Pre-rotate the content counter-clockwise so the viewer's clockwise /Rotate shows it upright.
    const W = page.getWidth();
    const H = page.getHeight();
    const origin = { 0: [0, 0], 90: [W, 0], 180: [W, H], 270: [0, H] }[rotate] as [number, number];
    page.drawImage(image, { x: origin[0], y: origin[1], ...PAGE, rotate: degrees(rotate) });
    if (spec.imageOnly) continue;
    page.drawPage(form, { x: 0, y: 0 });
    drawInvisibleText(page, font, OLD_PAGE_TEXT, 200);
  }
  return doc.save();
}

/**
 * Lines of text as a photo or scan saved as an image (ADR 50): `type` as the browser encodes it, 200
 * pixels to the inch, as renderTextImage draws them. With `stored: 'sideways'` the pixels are stored
 * turned a quarter counter-clockwise, as a phone held upright stores them, and need EXIF orientation 6
 * (`withOrientation`) to be seen upright.
 */
export async function makeTextImage(
  page: Page,
  lines: string[],
  type: 'image/png' | 'image/jpeg' | 'image/webp',
  stored: 'upright' | 'sideways' = 'upright',
): Promise<Uint8Array> {
  const upright = await renderTextImage(page, lines);
  const base64 = await page.evaluate(
    async ([png, mime, sideways]) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]));
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = sideways
        ? [bitmap.height, bitmap.width]
        : [bitmap.width, bitmap.height];
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      if (sideways) {
        // Turned a quarter counter-clockwise: the upright image's top-left lands at the bottom-left.
        ctx.translate(0, bitmap.width);
        ctx.rotate(-Math.PI / 2);
      }
      ctx.drawImage(bitmap, 0, 0);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b as Blob), mime, 0.92));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (const b of bytes) binary += String.fromCharCode(b);
      return btoa(binary);
    },
    [Buffer.from(upright).toString('base64'), type, stored === 'sideways'] as const,
  );
  const image = Buffer.from(base64, 'base64');
  return Uint8Array.from(type === 'image/jpeg' ? withoutMetadata(image) : image);
}

/** WebKit writes EXIF of its own into a canvas's JPEG; a photo has one, so the tests' must be the only one. */
function withoutMetadata(jpeg: Buffer): Buffer {
  const parts = [jpeg.subarray(0, 2)];
  let at = 2;
  while (jpeg[at + 1] !== 0xda) {
    const end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (jpeg[at + 1] !== 0xe1 && jpeg[at + 1] !== 0xed) parts.push(jpeg.subarray(at, end));
    at = end;
  }
  return Buffer.concat([...parts, jpeg.subarray(at)]);
}

/** A JPEG with an EXIF orientation added after its start marker. */
export function withOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  // Big-endian TIFF: one directory with one entry, Orientation (0x0112, SHORT, 1 value).
  const tiff = [
    0x4d,
    0x4d,
    0,
    42,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    orientation,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  const exif = [...Buffer.from('Exif\0\0', 'latin1'), ...tiff];
  const length = exif.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...exif, ...jpeg.subarray(2)]);
}

/**
 * Start converting the file just dropped. A dropped file waits on a review card (where a few pages
 * can be tried first) until the visitor converts it.
 */
export async function convert(page: Page): Promise<void> {
  await page.locator('.job.ready .convert').click();
}

/** Append a born-digital page: real, visible text drawn with a font (nothing to OCR). */
export async function addDigitalPage(pdf: Uint8Array, lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([PAGE.width, PAGE.height]);
  for (const [i, line] of lines.entries()) page.drawText(line, { x: 72, y: 700 - i * 22, size: 14, font });
  return doc.save();
}
