// Tesseract's text-only layer, written so viewers copy right-to-left text in reading order (ADR 30).
//
// Tesseract writes a right-to-left word (Hebrew, Arabic, ...) with a mirrored text matrix, whose x axis
// points left, and the word's characters in reading order from its right end. pdf.js and PDFKit
// (Preview) copy such text backwards: every word spelled from its end, and PDFKit even puts the lines
// in reverse order. PDFs made by other tools write right-to-left text the ordinary way: an unmirrored
// matrix and the glyphs in the order they stand from left to right, which viewers put back into reading
// order. So each mirrored word is drawn again that way, over exactly the same box: same baseline, same
// left and right ends, same horizontal scale.

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, type PDFPageLeaf } from 'pdf-lib';
import { decodeStream } from '../strip/page';
import { concat, latin1, type Op, tokenize } from '../strip/tokenizer';
import { withArabicMarks } from './arabic';

/** Right-to-left scripts: Hebrew to Arabic Extended-A, their presentation forms, and the SMP blocks. */
const RIGHT_TO_LEFT = /[֐-ࣿיִ-﷿ﹰ-﻿\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LEFT_TO_RIGHT = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
/** Arabic-script letters, whose bidi class (AL) makes a European number after them an Arabic one. */
const ARABIC = /[\u0600-\u07BF\u0860-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u;
/** Digits of bidi class EN: European and Extended Arabic-Indic (Persian, Urdu). */
const EUROPEAN_DIGIT = /[0-9\u06F0-\u06F9]/u;
/** Bidi class ET: signs that go with a European number, such as %, $, the shekel sign and the degree. */
const TERMINATOR = /[#$%\u00A2-\u00A5\u00B0\u00B1\u0609\u060A\u066A\u2030-\u2034\u20A0-\u20CF\u2213]/u;

type Matrix = [number, number, number, number, number, number];

/**
 * `layerPdf` with its right-to-left words written in visual order and, if `arabicMarks`, with Arabic
 * punctuation (ADR 81); or `layerPdf` itself when `text` (what Tesseract read) has no right-to-left
 * letters, there is nothing to change, or the layer holds something this rewrite does not know how to
 * place.
 */
export async function readableRightToLeft(
  layerPdf: Uint8Array,
  text: string,
  arabicMarks = false,
): Promise<Uint8Array> {
  if (!RIGHT_TO_LEFT.test(text)) return layerPdf;
  const doc = await PDFDocument.load(layerPdf, { updateMetadata: false });
  const page = doc.getPage(0);
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray ? contents.asArray().map((s) => doc.context.lookup(s)) : [contents];
  const parts = streams.map((stream) => decodeStream(stream));
  if (parts.some((part) => part === null)) return layerPdf;
  const width = glyphWidth(doc, page.node);
  if (width === null) return layerPdf;
  const rewritten = visualOrder(concat(parts as Uint8Array[], 10), width, arabicMarks);
  if (!rewritten) return layerPdf;
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(rewritten)));
  return doc.save();
}

/**
 * The width of every glyph of the layer's font, in thousandths of the font size: Tesseract's
 * GlyphLessFont gives all of them its CID font's /DW (500). `null` for any other font.
 */
function glyphWidth(doc: PDFDocument, page: PDFPageLeaf): number | null {
  const fonts = page.Resources()?.lookup(PDFName.of('Font'));
  if (!(fonts instanceof PDFDict)) return null;
  const widths = new Set<number>();
  for (const [, ref] of fonts.entries()) {
    const font = doc.context.lookup(ref);
    const descendants = font instanceof PDFDict ? font.lookup(PDFName.of('DescendantFonts')) : undefined;
    const cidFont = descendants instanceof PDFArray ? doc.context.lookup(descendants.get(0)) : undefined;
    if (!(cidFont instanceof PDFDict) || cidFont.has(PDFName.of('W'))) return null;
    const dw = cidFont.lookup(PDFName.of('DW'));
    widths.add(dw instanceof PDFNumber ? dw.asNumber() : 1000);
  }
  return widths.size === 1 ? ([...widths][0] as number) : null;
}

/** A word as shown: its unmirrored line matrix, glyphs in visual order, and the text state it needs. */
interface Word {
  matrix: Matrix;
  hex: string;
  /** Its characters in reading order, as Tesseract wrote them. */
  units: string[];
  font: string;
  size: number;
  scale: number;
  mirrored: boolean;
  /** Its glyphs are its characters exactly reversed: right-to-left letters only, no number or Latin run. */
  reversed: boolean;
}

/**
 * The content stream with every word shown under a mirrored text matrix moved to an unmirrored one,
 * glyphs in visual order, and with `arabicMarks` every word's punctuation corrected first; `null` when
 * that changes nothing, or when the stream uses text operators Tesseract does not write (then the
 * placement can't be worked out for sure). Tesseract shows one word per `TJ` with a single string,
 * placed by `Tm` and `Td`, in reading order. A line that holds a mirrored word is shown from left to
 * right instead, each word moved by `Td` from the one before, and each right-to-left word marked
 * `/ReversedChars`: the form Chromium's PDF printer writes. PDFKit takes a pen that moves back for a new
 * line, so reading order would split every word onto a line of its own.
 */
export function visualOrder(stream: Uint8Array, glyphWidth: number, arabicMarks = false): Uint8Array | null {
  const ops = tokenize(stream);
  if (!ops) return null;
  const text = (op: Op, k: number) => latin1(stream, op.operands[k]?.[0] ?? 0, op.operands[k]?.[1] ?? 0);
  // First what is drawn: other operators as they are, words with where they are.
  const items: (string | Word)[] = [];
  let line: Matrix = [1, 0, 0, 1, 0, 0];
  let font = '';
  let size = 0;
  let scale = 100;
  let corrected = false;
  for (const op of ops) {
    switch (op.name) {
      case 'BT':
        line = [1, 0, 0, 1, 0, 0];
        items.push('BT');
        break;
      case 'Tm': {
        const m = op.operands.map((_, k) => Number(text(op, k)));
        if (m.length !== 6 || m.some((n) => !Number.isFinite(n))) return null;
        line = m as Matrix;
        break;
      }
      case 'Td': {
        const [tx, ty] = [Number(text(op, 0)), Number(text(op, 1))];
        if (op.operands.length !== 2 || !Number.isFinite(tx) || !Number.isFinite(ty)) return null;
        const [a, b, c, d, e, f] = line;
        line = [a, b, c, d, e + tx * a + ty * c, f + tx * b + ty * d];
        break;
      }
      case 'Tf':
        font = text(op, 0);
        size = Number(text(op, 1));
        if (!font.startsWith('/') || !Number.isFinite(size)) return null;
        break;
      case 'Tz':
        scale = Number(text(op, 0));
        if (!Number.isFinite(scale)) return null;
        break;
      case 'TJ':
      case 'Tj': {
        let hex = shownHex(op, text);
        if (hex === null || !font) return null;
        const [a, b, c, d, e, f] = line;
        let units = hex.match(/.{4}/g) ?? [];
        if (arabicMarks) {
          const read = pointsOf(units).join('');
          const word = withArabicMarks(read);
          if (word !== read) {
            corrected = true;
            hex = hexOf([...word]);
            units = hex.match(/.{4}/g) ?? [];
          }
        }
        if (a * d - b * c >= 0) {
          items.push({ matrix: line, hex, units, font, size, scale, mirrored: false, reversed: false });
          break;
        }
        // The word runs from the matrix origin a width W along the mirrored x axis, which points left:
        // its left end is there. Unmirrored, x points right from that end over the same W. Its glyphs
        // are put in visual order once its line is known.
        const w = (units.length * glyphWidth * size * scale) / 100_000;
        items.push({
          matrix: [-a, -b, c, d, e + w * a, f + w * b],
          hex,
          units,
          font,
          size,
          scale,
          mirrored: true,
          reversed: false,
        });
        break;
      }
      case 'TD':
      case 'T*':
      case "'":
      case '"':
      case 'Tc':
      case 'Tw':
      case 'TL':
      case 'Ts':
        return null; // not written by Tesseract: what they do to the placement isn't followed here
      default:
        items.push(latin1(stream, op.start, op.end));
    }
  }
  if (!corrected && !items.some((item) => typeof item !== 'string' && item.mirrored)) return null;

  // Then each line that holds a mirrored word in left-to-right order, and the whole stream written out.
  const out: string[] = [];
  let placed: Matrix | null = null;
  let state = { font: '', size: Number.NaN, scale: Number.NaN };
  const show = (word: Word) => {
    if (word.font !== state.font || word.size !== state.size)
      out.push(`${word.font} ${number(word.size)} Tf`);
    if (word.scale !== state.scale) out.push(`${number(word.scale)} Tz`);
    state = word;
    const shown = `${placed ? move(placed, word.matrix) : place(word.matrix)} [<${word.hex}>] TJ`;
    // The PDF standard's mark for glyphs in visual order (Acrobat reads it; Chromium writes it).
    out.push(word.reversed ? `/ReversedChars BMC ${shown} EMC` : shown);
    placed = word.matrix;
  };
  for (let i = 0; i < items.length;) {
    const item = items[i] as string | Word;
    if (typeof item === 'string') {
      if (item === 'BT') placed = null;
      out.push(item);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < items.length && typeof items[j] !== 'string' && sameLine(item, items[j] as Word)) j++;
    const words = items.slice(i, j) as Word[];
    // In reading order (as written), each mirrored word's glyphs in visual order: whether a number
    // in it is Arabic or European for the bidi algorithm depends on the letters before it on the line.
    let afterArabic = false;
    for (const word of words) {
      if (word.mirrored) {
        word.hex = visual(word.units, afterArabic);
        word.reversed = word.hex === hexOf(pointsOf(word.units).reverse());
      }
      afterArabic = endsAfterArabic(pointsOf(word.units), afterArabic);
    }
    if (words.some((word) => word.mirrored))
      words.sort((x, y) => along(item.matrix, x.matrix) - along(item.matrix, y.matrix));
    for (const word of words) show(word);
    i = j;
  }
  return new TextEncoder().encode(out.join('\n'));
}

/** Whether `word` is on the line `first` starts: the same direction, and about the same baseline. */
function sameLine(first: Word, word: Word): boolean {
  const [line, m] = [first.matrix, word.matrix];
  if (line.slice(0, 4).some((v, k) => Math.abs(v - (m[k] as number)) > 1e-3)) return false;
  const [a, b, c, d] = line;
  // Tesseract gives each word its own baseline, which drifts along a sloping line; lines are at least
  // a font size apart.
  const across = ((m[4] - line[4]) * c + (m[5] - line[5]) * d) / Math.hypot(c, d);
  return Math.abs(across) < 0.5 * Math.max(first.size, word.size) && a * d - b * c > 0;
}

/** How far along `line`'s direction the origin of `m` lies from `line`'s origin. */
const along = (line: Matrix, m: Matrix) =>
  ((m[4] - line[4]) * line[0] + (m[5] - line[5]) * line[1]) / Math.hypot(line[0], line[1]);

const place = (m: Matrix) => `${m.map(number).join(' ')} Tm`;

/** `Td` from the line matrix `from` to `to` when they differ only in origin, else `Tm` to `to`. */
function move(from: Matrix, to: Matrix): string {
  const [a, b, c, d, e, f] = from;
  if (from.slice(0, 4).some((v, k) => Math.abs(v - (to[k] as number)) > 1e-6)) return place(to);
  // Solve to's origin = from's origin + tx (a, b) + ty (c, d) for the move in text space.
  const [dx, dy] = [to[4] - e, to[5] - f];
  const det = a * d - b * c;
  return `${number((dx * d - dy * c) / det)} ${number((dy * a - dx * b) / det)} Td`;
}
const number = (n: number) => String(Math.round(n * 1000) / 1000);

/** The hex digits of a show of one hex string (`<...> Tj` or `[<...>] TJ`); `null` for anything else. */
function shownHex(op: Op, text: (op: Op, k: number) => string): string | null {
  const parts = op.operands.map((_, k) => text(op, k));
  const strings =
    op.name === 'TJ' ? (parts[0] === '[' && parts.at(-1) === ']' ? parts.slice(1, -1) : null) : parts;
  if (!strings || strings.length !== 1) return null;
  const hex = /^<([0-9a-fA-F\s]*)>$/.exec(strings[0] ?? '')?.[1]?.replace(/\s/g, '');
  return hex !== undefined && hex.length % 4 === 0 ? hex : null;
}

/**
 * A right-to-left word's glyphs (UTF-16 code units, as hex, in reading order) in the order they stand
 * from left to right, as the Unicode bidi algorithm lays them out: runs that read left to right
 * (numbers, Latin words) keep their order, everything else is reversed, and the runs themselves are
 * reversed. A neutral character (space, punctuation) between two left-to-right ones belongs to their
 * run, as the "." in "3.14". A sign such as % or $ next to a European number belongs to the number
 * (rule W5), unless an Arabic letter comes before the number on the line (`afterArabic`, or within
 * the word): then the number is an Arabic one (rule W2), and the sign stays outside it.
 */
export function visual(units: readonly string[], afterArabic = false): string {
  const points = pointsOf(units);
  let arabic = afterArabic;
  const european = points.map((p) => {
    arabic = endsAfterArabic([p], arabic);
    return EUROPEAN_DIGIT.test(p) && !arabic;
  });
  // Digits read left to right in every script, Arabic-Indic ones included.
  const ltr = points.map((p) => DIGIT.test(p) || (LEFT_TO_RIGHT.test(p) && !RIGHT_TO_LEFT.test(p)));
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i] as string;
    const neutral = !LEFT_TO_RIGHT.test(p) && !DIGIT.test(p); // e.g. "." or the Arabic decimal separator
    if (neutral && ltr[i - 1] && ltr[i + 1]) ltr[i] = true;
  }
  for (let i = 0; i < points.length; i++) {
    if (!european[i]) continue;
    for (let k = i - 1; k >= 0 && TERMINATOR.test(points[k] as string); k--) ltr[k] = true;
    for (let k = i + 1; k < points.length && TERMINATOR.test(points[k] as string); k++) ltr[k] = true;
  }
  const runs: { ltr: boolean; points: string[] }[] = [];
  for (const [i, p] of points.entries()) {
    const last = runs.at(-1);
    if (last && last.ltr === ltr[i]) last.points.push(p);
    else runs.push({ ltr: Boolean(ltr[i]), points: [p] });
  }
  return hexOf(runs.reverse().flatMap((run) => (run.ltr ? run.points : run.points.reverse())));
}

/** Code points from UTF-16 code units as hex. */
const pointsOf = (units: readonly string[]) => [
  ...String.fromCharCode(...units.map((u) => Number.parseInt(u, 16))),
];

/**
 * Whether the last strong character up to the end of `points` is an Arabic letter (bidi class AL),
 * `before` when `points` has none. The directional marks count: LRM and RLM as strong, ALM as Arabic.
 */
function endsAfterArabic(points: readonly string[], before: boolean): boolean {
  let arabic = before;
  for (const p of points) {
    if (p === '\u061C') arabic = true;
    else if (p === '\u200E' || p === '\u200F') arabic = false;
    else if (LEFT_TO_RIGHT.test(p)) arabic = ARABIC.test(p);
  }
  return arabic;
}

/** Code points as the hex of their UTF-16 code units, as GlyphLessFont's CIDs are. */
function hexOf(points: readonly string[]): string {
  let hex = '';
  for (const p of points) {
    for (let k = 0; k < p.length; k++) hex += p.charCodeAt(k).toString(16).toUpperCase().padStart(4, '0');
  }
  return hex;
}
