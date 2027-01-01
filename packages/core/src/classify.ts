// Decides whether a page needs OCR, from pdf.js's operator list.
import { OPS, type PDFPageProxy } from 'pdfjs-dist';
import { READ_ANNOTATIONS } from './render';

export interface PageContent {
  /** Non-space glyphs drawn in a visible text render mode. */
  visibleGlyphs: number;
  /** Their characters, in the order they are drawn, without spaces. */
  visibleText: string;
  /** Area painted by images as a fraction of the page (overlaps counted twice, capped at 1). */
  imageCoverage: number;
  /**
   * Resolution of the page's scan, in pixels per inch of the page as pdf.js draws it: the finest of
   * the images that each cover at least SCAN_COVERAGE of the page, along its finer axis. The finest,
   * not the largest: a compressed scan (MRC) lays a coarse background under a fine mask of its text.
   * Null when no image covers that much, or when the page already has real text: its large image is
   * then a photo or a background, not a scan of the page (ADR 38).
   */
  scanDpi: number | null;
}

/** A page with at least this much visible text, mostly not covered by images, already has real text. */
export const MIN_VISIBLE_GLYPHS = 50;
export const MAX_IMAGE_COVERAGE = 0.5;
/**
 * A page OCR read anyway (its images cover too much of it) whose reading is at least this share of
 * text the page already shows, as pairs of neighbouring characters, found nothing new (ADR 29).
 */
export const MIN_REPEATED_SHARE = 0.8;
/** An image covering at least this share of a page without real text is a scan of it (ADR 38), not a logo. */
export const SCAN_COVERAGE = 0.25;

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const INVISIBLE_MODES = new Set([3, 7]);
const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintSolidColorImageMask,
]);

/** A transform from the operator list, which pdf.js may hand over as a typed array; null if it isn't one. */
function asMatrix(value: unknown): Matrix | null {
  const numbers =
    Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value as ArrayLike<number>) : [];
  return numbers.length === 6 && numbers.every(Number.isFinite) ? (numbers as Matrix) : null;
}

/** An image's size in pixels, from its painting operator; null for those without one (repeats, 1x1 masks). */
function imagePixels(fn: number, args: unknown[] | null): { width: number; height: number } | null {
  let size: { width?: unknown; height?: unknown } | undefined;
  if (fn === OPS.paintImageXObject) size = { width: args?.[1], height: args?.[2] };
  else if (fn === OPS.paintImageMaskXObject || fn === OPS.paintInlineImageXObject)
    size = args?.[0] as typeof size;
  const width = Number(size?.width);
  const height = Number(size?.height);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The non-space glyphs of a text-showing operator: how many, and their characters. */
function glyphText(glyphs: unknown): { count: number; text: string } {
  const found = { count: 0, text: '' };
  if (!Array.isArray(glyphs)) return found;
  for (const g of glyphs) {
    const unicode = (g as { unicode?: unknown } | null)?.unicode;
    if (typeof unicode === 'string' && unicode.trim()) {
      found.count++;
      found.text += unicode;
    }
  }
  return found;
}

export async function analysePage(page: PDFPageProxy): Promise<PageContent> {
  // What OCR would read: form fields are left out of both (ADR 26).
  const { fnArray, argsArray } = await page.getOperatorList({
    intent: 'print',
    annotationMode: READ_ANNOTATIONS,
  });
  // In the units the content stream draws in, as the transforms below are. (The viewport would scale
  // them by /UserUnit.)
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0)) || 1;

  let ctm: Matrix = IDENTITY;
  let renderMode = 0;
  const stack: { ctm: Matrix; renderMode: number }[] = [];
  let visibleGlyphs = 0;
  const visibleText: string[] = [];
  let imageArea = 0;
  let scanDpi: number | null = null;
  const countVisible = (glyphs: unknown) => {
    if (INVISIBLE_MODES.has(renderMode)) return;
    const { count, text } = glyphText(glyphs);
    visibleGlyphs += count;
    visibleText.push(text);
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown[] | null;
    switch (fn) {
      case OPS.save:
        stack.push({ ctm, renderMode });
        break;
      case OPS.restore:
        ({ ctm, renderMode } = stack.pop() ?? { ctm: IDENTITY, renderMode: 0 });
        break;
      case OPS.transform:
        ctm = multiply(ctm, args as Matrix);
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ctm, renderMode });
        ctm = multiply(ctm, asMatrix(args?.[0]) ?? IDENTITY);
        break;
      case OPS.beginAnnotation:
        // pdf.js draws an annotation's appearance from the page's own coordinates and text state:
        // the transform that fits it to the annotation's rectangle, then the appearance's matrix.
        stack.push({ ctm, renderMode });
        ctm = multiply(asMatrix(args?.[2]) ?? IDENTITY, asMatrix(args?.[3]) ?? IDENTITY);
        renderMode = 0;
        break;
      case OPS.paintFormXObjectEnd:
      case OPS.endAnnotation:
        ({ ctm, renderMode } = stack.pop() ?? { ctm: IDENTITY, renderMode: 0 });
        break;
      case OPS.setTextRenderingMode:
        renderMode = Number(args?.[0] ?? 0);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
        countVisible(args?.[0]);
        break;
      case OPS.nextLineSetSpacingShowText:
        countVisible(args?.[2]);
        break;
      default: {
        if (fn === undefined || !IMAGE_OPS.has(fn)) break;
        // An image is painted into the unit square of the current transform: its width runs along
        // the transform's first column and its height along the second, in units of 1/72 inch.
        const area = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
        imageArea += area;
        const pixels = imagePixels(fn, args);
        if (!pixels || area < SCAN_COVERAGE * pageArea) break;
        const perUnit = Math.max(
          pixels.width / Math.hypot(ctm[0], ctm[1]),
          pixels.height / Math.hypot(ctm[2], ctm[3]),
        );
        const dpi = (perUnit * 72) / (page.userUnit || 1);
        if (Number.isFinite(dpi)) scanDpi = Math.max(scanDpi ?? 0, dpi);
      }
    }
  }
  const content = {
    visibleGlyphs,
    visibleText: visibleText.join(''),
    imageCoverage: Math.min(1, imageArea / pageArea),
    scanDpi,
  };
  // A page that already has real text is read only when OCR is forced. Its text is drawn, so it
  // reads best at the full resolution, whatever a photo on it was made at.
  return hasRealText(content) ? { ...content, scanDpi: null } : content;
}

export const hasRealText = (content: PageContent): boolean =>
  content.visibleGlyphs >= MIN_VISIBLE_GLYPHS && content.imageCoverage < MAX_IMAGE_COVERAGE;

/**
 * Whether what OCR read on a page is, for the most part, text the page already shows (ADR 29): real
 * text drawn over an image that covers most of the page, such as a background or a letterhead. Its
 * new layer would only repeat that text in search and copy-paste. Compared as pairs of neighbouring
 * characters, ignoring case, spaces and ligatures, so OCR's small misreadings and the order pdf.js
 * draws words in matter little. Arabic punctuation counts as the English kind, so correcting it in what
 * was read never decides whether a page is kept (ADR 81). A page whose image shows text of its own beyond
 * a fifth of what was read, or whose visible text is only a line or two over a scan, is not a repeat.
 */
export function repeatsVisibleText(content: PageContent, ocrText: string): boolean {
  if (content.visibleGlyphs < MIN_VISIBLE_GLYPHS) return false;
  const read = characterPairs(ocrText);
  if (!read.length) return false;
  const shown = new Map<string, number>();
  for (const pair of characterPairs(content.visibleText)) shown.set(pair, (shown.get(pair) ?? 0) + 1);
  let repeated = 0;
  for (const pair of read) {
    const left = shown.get(pair) ?? 0;
    if (left === 0) continue;
    repeated++;
    shown.set(pair, left - 1);
  }
  return repeated / read.length >= MIN_REPEATED_SHARE;
}

function characterPairs(text: string): string[] {
  const sameMarks = text
    .replace(/\u060C/g, ',')
    .replace(/\u061B/g, ';')
    .replace(/\u061F/g, '?');
  const chars = [...sameMarks.normalize('NFKC').toLowerCase().replace(/\s+/g, '')];
  return chars.slice(1).map((char, i) => `${chars[i]}${char}`);
}

/** The page's existing text, for the .txt output of pages kept as they are. */
export async function existingText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  return content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join('');
}
