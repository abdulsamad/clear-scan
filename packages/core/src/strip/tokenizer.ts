// A minimal PDF content-stream tokenizer that removes invisible text.
//
// Scanned PDFs usually carry an OCR text layer drawn in text render mode 3 (invisible).
// We drop every text-showing operator (Tj, TJ, ', ") - together with its operands - while the
// render mode is 3, and leave everything else (images, vector drawing, visible text) untouched.
// This is what `ocrmypdf --redo-ocr` does before adding a fresh layer.

const isWhitespace = (c: number): boolean =>
  c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;

const isDelimiter = (c: number): boolean =>
  c === 40 ||
  c === 41 ||
  c === 60 ||
  c === 62 ||
  c === 91 ||
  c === 93 ||
  c === 123 ||
  c === 125 ||
  c === 47 ||
  c === 37;

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const TEXT_SHOW = new Set(['Tj', 'TJ', "'", '"']);
const INVISIBLE = 3;
/** ' and " also advance to the next line; keep that effect so later text keeps its position. */
const NEXT_LINE = new Uint8Array([32, 84, 42, 32]); // " T* "

export interface StripResult {
  /** The cleaned stream, or `null` when nothing changed. */
  bytes: Uint8Array | null;
  /** Whether any text (a text object, a font selection or a text-showing operator) is left. */
  textRemains: boolean;
}

interface Range {
  start: number;
  end: number;
  replacement?: Uint8Array;
}

/**
 * Removes invisible text from a content stream. `initialRenderMode` is the text render mode in
 * effect when the stream starts (0 for pages).
 *
 * Text-showing operators drawn in render mode 3 are dropped with their operands. If that leaves no
 * text-showing operator at all, the now-empty text objects (BT ... ET, with their font and position
 * settings) are dropped too - safe only then, because text state set in one text object carries
 * over to later ones.
 */
export function stripInvisibleText(bytes: Uint8Array, initialRenderMode = 0): StripResult {
  const n = bytes.length;
  const removed: Range[] = [];
  const textObjects: Range[] = [];
  const fontSelections: number[] = [];
  let keptShows = 0;
  let textObjectStart = -1;
  let operandsStart = -1; // first byte of the current operator's operands
  let lastNumber = 0;
  let renderMode = initialRenderMode;
  const renderModeStack: number[] = [];
  let i = 0;

  const operand = (pos: number) => {
    if (operandsStart < 0) operandsStart = pos;
  };
  const at = (k: number): number => bytes[k] ?? 0;

  while (i < n) {
    const c = at(i);
    if (isWhitespace(c)) {
      i++;
      continue;
    }
    if (c === 37) {
      // % comment to end of line
      while (i < n && at(i) !== 10 && at(i) !== 13) i++;
      continue;
    }
    const start = i;
    if (c === 40) {
      // (literal string) with nesting and backslash escapes
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        const d = at(i);
        if (d === 92) {
          i += 2;
          continue;
        }
        if (d === 40) depth++;
        else if (d === 41) depth--;
        i++;
      }
      operand(start);
      continue;
    }
    if (c === 60) {
      // << dictionary start, or <hex string>
      if (at(i + 1) === 60) {
        i += 2;
        operand(start);
        continue;
      }
      while (i < n && at(i) !== 62) i++;
      i++;
      operand(start);
      continue;
    }
    if (c === 62) {
      i += at(i + 1) === 62 ? 2 : 1;
      continue;
    }
    if (c === 91 || c === 123) {
      operand(start);
      i++;
      continue;
    }
    if (c === 93 || c === 125 || c === 41) {
      i++;
      continue;
    }
    if (c === 47) {
      // /Name
      i++;
      while (i < n && !isWhitespace(at(i)) && !isDelimiter(at(i))) i++;
      operand(start);
      continue;
    }
    while (i < n && !isWhitespace(at(i)) && !isDelimiter(at(i))) i++;
    let token = '';
    for (let k = start; k < i; k++) token += String.fromCharCode(at(k));
    if (NUMBER.test(token)) {
      lastNumber = Number.parseFloat(token);
      operand(start);
      continue;
    }
    if (token === 'true' || token === 'false' || token === 'null') {
      operand(start);
      continue;
    }

    // Operator
    const opStart = operandsStart >= 0 ? operandsStart : start;
    operandsStart = -1;
    if (token === 'q') renderModeStack.push(renderMode);
    else if (token === 'Q') renderMode = renderModeStack.pop() ?? initialRenderMode;
    else if (token === 'Tr') renderMode = lastNumber;
    else if (token === 'Tf') fontSelections.push(opStart);
    else if (token === 'BT') textObjectStart = opStart;
    else if (token === 'ET' && textObjectStart >= 0) {
      textObjects.push({ start: textObjectStart, end: i });
      textObjectStart = -1;
    } else if (token === 'BI') {
      // Inline image: binary data runs from "ID" to "EI" and must not be tokenised.
      const id = findOperator(bytes, i, 73, 68); // "ID"
      if (id < 0) break;
      const ei = findEndOfInlineImage(bytes, id + 3);
      i = ei < 0 ? n : ei + 2;
    } else if (TEXT_SHOW.has(token)) {
      if (renderMode === INVISIBLE) {
        // ' and " also move to the next line; keep that so later text stays in place.
        removed.push({
          start: opStart,
          end: i,
          ...(token === "'" || token === '"' ? { replacement: NEXT_LINE } : {}),
        });
      } else {
        keptShows++;
      }
    }
  }

  const dropTextObjects = keptShows === 0 && textObjects.length > 0;
  const ranges = dropTextObjects
    ? [
        ...textObjects,
        ...removed.filter((r) => !textObjects.some((t) => r.start >= t.start && r.end <= t.end)),
      ]
    : removed;
  const inRange = (pos: number) => ranges.some((r) => pos >= r.start && pos < r.end);
  const textRemains =
    keptShows > 0 ||
    (!dropTextObjects && textObjects.length > 0) ||
    fontSelections.some((pos) => !inRange(pos));
  if (!ranges.length) return { bytes: null, textRemains };

  ranges.sort((a, b) => a.start - b.start);
  const pieces: Uint8Array[] = [];
  let keepFrom = 0;
  for (const range of ranges) {
    if (range.start < keepFrom) continue; // nested in a range already removed
    pieces.push(bytes.subarray(keepFrom, range.start));
    if (range.replacement) pieces.push(range.replacement);
    keepFrom = range.end;
  }
  pieces.push(bytes.subarray(keepFrom));
  return { bytes: concat(pieces), textRemains };
}

/** Convenience wrapper: the cleaned stream, or `null` when nothing changed. */
export function stripInvisibleTextOps(bytes: Uint8Array, initialRenderMode = 0): Uint8Array | null {
  return stripInvisibleText(bytes, initialRenderMode).bytes;
}

function findOperator(b: Uint8Array, from: number, c0: number, c1: number): number {
  for (let i = from; i < b.length - 1; i++) {
    if (
      b[i] === c0 &&
      b[i + 1] === c1 &&
      isWhitespace(b[i - 1] ?? 32) &&
      (i + 2 >= b.length || isWhitespace(b[i + 2] ?? 32))
    ) {
      return i;
    }
  }
  return -1;
}

function findEndOfInlineImage(b: Uint8Array, from: number): number {
  for (let i = from; i < b.length - 1; i++) {
    if (
      b[i] === 69 && // E
      b[i + 1] === 73 && // I
      isWhitespace(b[i - 1] ?? 32) &&
      (i + 2 >= b.length || isWhitespace(b[i + 2] ?? 32) || isDelimiter(b[i + 2] ?? 32))
    ) {
      return i;
    }
  }
  return -1;
}

export function concat(parts: readonly Uint8Array[], separator?: number): Uint8Array {
  const sepLen = separator === undefined ? 0 : 1;
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length + sepLen, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
    if (separator !== undefined) out[o++] = separator;
  }
  return out;
}
