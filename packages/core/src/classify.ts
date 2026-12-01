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
}

/** A page with at least this much visible text, mostly not covered by images, already has real text. */
export const MIN_VISIBLE_GLYPHS = 50;
export const MAX_IMAGE_COVERAGE = 0.5;
/**
 * A page OCR read anyway (its images cover too much of it) whose reading is at least this share of
 * text the page already shows, as pairs of neighbouring characters, found nothing new (ADR 29).
 */
export const MIN_REPEATED_SHARE = 0.8;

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
  const view = page.getViewport({ scale: 1 });
  const pageArea = Math.abs(view.width * view.height) || 1;

  let ctm: Matrix = IDENTITY;
  let renderMode = 0;
  const stack: { ctm: Matrix; renderMode: number }[] = [];
  let visibleGlyphs = 0;
  const visibleText: string[] = [];
  let imageArea = 0;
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
        if (Array.isArray(args?.[0])) ctm = multiply(ctm, args[0] as Matrix);
        break;
      case OPS.paintFormXObjectEnd:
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
      default:
        // An image is painted into the unit square of the current transform.
        if (fn !== undefined && IMAGE_OPS.has(fn)) imageArea += Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
    }
  }
  return {
    visibleGlyphs,
    visibleText: visibleText.join(''),
    imageCoverage: Math.min(1, imageArea / pageArea),
  };
}

export const hasRealText = (content: PageContent): boolean =>
  content.visibleGlyphs >= MIN_VISIBLE_GLYPHS && content.imageCoverage < MAX_IMAGE_COVERAGE;

/**
 * Whether what OCR read on a page is, for the most part, text the page already shows (ADR 29): real
 * text drawn over an image that covers most of the page, such as a background or a letterhead. Its
 * new layer would only repeat that text in search and copy-paste. Compared as pairs of neighbouring
 * characters, ignoring case, spaces and ligatures, so OCR's small misreadings and the order pdf.js
 * draws words in matter little. A page whose image shows text of its own beyond a fifth of what was
 * read, or whose visible text is only a line or two over a scan, is not a repeat.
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
  const chars = [...text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')];
  return chars.slice(1).map((char, i) => `${chars[i]}${char}`);
}

/** The page's existing text, for the .txt output of pages kept as they are. */
export async function existingText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  return content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join('');
}
