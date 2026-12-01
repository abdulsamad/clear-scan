// A minimal PDF content-stream tokenizer that removes invisible text.
//
// Scanned PDFs usually carry an OCR text layer drawn in text render mode 3 (invisible).
// We drop every text-showing operator (Tj, TJ, ', ") - together with its operands - while the
// render mode is 3, and leave everything else (images, vector drawing, visible text) untouched.
// This is what `ocrmypdf --redo-ocr` does before adding a fresh layer.
//
// Removing text must never change what the page looks like (ADR 15). Three things make that subtle:
// - Text state (Tc Tw Tz TL Tf Tr Ts) and colours, line widths, /ExtGState etc. are part of the graphics
//   state, so a setting made inside a text object still holds after ET. When a text object is dropped,
//   everything in it except BT/ET, positioning and the invisible text stays; text state settings stay
//   only while something later can still see them (visible text, or a Form XObject that inherits them).
// - Showing a string moves the pen. An invisible string that the next visible string starts after
//   (same line, no repositioning in between) is kept: removing it would shift the visible text.
// - Inline image data is binary. Where it ends must be known for sure (from its size, or a clearly
//   valid "EI"); otherwise the stream is left alone. A final check compares every non-text operator
//   and all image data before and after, and keeps the original stream if anything differs.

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

const isRegular = (c: number): boolean => !isWhitespace(c) && !isDelimiter(c);

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const TEXT_SHOW = new Set(['Tj', 'TJ', "'", '"']);
/** Operators that only move the text matrix, which BT resets: no effect outside their text object. */
const TEXT_POSITION = new Set(['Td', 'TD', 'Tm', 'T*']);
/** Text state operators. They are part of the graphics state, so they outlive ET (only Q undoes them). */
const TEXT_STATE = ['Tc', 'Tw', 'Tz', 'TL', 'Tf', 'Tr', 'Ts'] as const;
type TextParam = (typeof TEXT_STATE)[number];
const isTextState = (name: string): name is TextParam => (TEXT_STATE as readonly string[]).includes(name);
/** Every operator that belongs to text; anything else must come out of a rewrite byte for byte. */
const TEXT_OPERATORS = new Set(['BT', 'ET', ...TEXT_POSITION, ...TEXT_SHOW, ...TEXT_STATE]);
const OPERATORS = new Set([
  ...TEXT_OPERATORS,
  ...['b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP'],
  ...['EI', 'EMC', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm'],
  ...['M', 'MP', 'n', 'q', 'Q', 're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'v'],
  ...['w', 'W', 'W*', 'y'],
]);
const INVISIBLE = 3;
/** Clip only: adds the glyphs to the clipping path and paints nothing. */
const CLIP_ONLY = 7;
/** Operators that paint (text that paints is told apart by its render mode). */
const PAINTING = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's', 'sh', 'Do', 'BI']);
/** Render modes 4-7 add the text to the clipping path at ET. */
const FIRST_CLIP_MODE = 4;

export interface StripResult {
  /** The cleaned stream, or `null` when nothing changed. */
  bytes: Uint8Array | null;
  /** Whether any text (a text object, a font selection or a text-showing operator) is left. */
  textRemains: boolean;
  /**
   * Each XObject drawn (`/Name Do`, name without the slash) with the render mode in effect there,
   * which a form inherits. Absent when the stream could not be read for sure.
   */
  draws?: { name: string; renderMode: number }[];
}

export type Span = readonly [start: number, end: number];

/** A transformation matrix `[a b c d e f]`, as `cm` and `Tm` take it. */
export type Matrix = [number, number, number, number, number, number];

/**
 * Whether the XObject drawn as `name` at a point of the stream hides everything drawn before it: the
 * caller knows the image and the page's area. Asked only where nothing could make the draw partly
 * transparent or partly hidden in the stream itself (no `gs`, no clip, no optional content in effect).
 */
export type Covers = (draw: { name: string; ctm: Matrix }) => boolean;

export interface Op {
  name: string;
  /** First byte of the operands, or of the operator when it has none. */
  start: number;
  /** One past the operator (for BI: past the closing EI). */
  end: number;
  operands: Span[];
}

interface TextObject {
  bt: number;
  /** Index of the closing ET, or -1 when the object is never closed (then it is kept). */
  et: number;
  /** A clipping render mode was in effect: ET may change the clip even with no text shown. */
  clips: boolean;
}

/** A text state setting kept from a dropped text object only while something later can see it. */
interface Setting {
  param: TextParam;
  /** Replacement text, or `null` to keep the operator as it is. */
  text: string | null;
  keep: boolean;
}

/**
 * Removes invisible text from a content stream. `initialRenderMode` is the text render mode in
 * effect when the stream starts (0 for pages). `drawsForm(name)` says whether `name Do` draws a Form
 * XObject (which inherits the text state); unknown names should answer `true`. `type3Font(name)` says
 * whether the font `name Tf` selects may be a Type 3 font, whose glyphs pdf.js paints in every render
 * mode but 3; unknown names, and `undefined` for a font the stream shows text in without selecting it,
 * should answer `true`.
 *
 * Text-showing operators drawn in render mode 3 are dropped with their operands. A text object left
 * with no text is dropped too, keeping the effect of every state setting made inside it. With
 * `covers`, text filled or stroked (render modes 0-2) before a draw that hides everything is dropped
 * the same way (ADR 33): an opaque image over the whole page, as some scanners put over their text.
 * Clip-only text (mode 7) goes too where nothing is painted through the clip it sets (ADR 34).
 */
export function stripInvisibleText(
  bytes: Uint8Array,
  initialRenderMode = 0,
  drawsForm: (name: string) => boolean = () => true,
  type3Font: (name: string | undefined) => boolean = () => true,
  covers?: Covers,
): StripResult {
  const ops = tokenize(bytes);
  // Not sure where an inline image ends: leave the stream (and its fonts) alone.
  if (!ops) return { bytes: null, textRemains: true };
  const text = (span: Span | undefined) => (span ? latin1(bytes, span[0], span[1]) : '');
  const lastOperand = (op: Op) => text(op.operands[op.operands.length - 1]);

  // Forward: render mode (saved by q, restored by Q), text objects, which shows are invisible.
  const objectOf: number[] = [];
  const objects: TextObject[] = [];
  const invisible = new Set<number>();
  const modes: number[] = [];
  const draws: NonNullable<StripResult['draws']> = [];
  let mode = initialRenderMode;
  let current = -1;
  // For `covers`: the CTM, and whether anything could make a draw partly transparent or hidden. For
  // clip-only text: the font selected (`undefined` until the stream selects one).
  const states: { ctm: Matrix; plain: boolean; font: string | undefined }[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let plain = true;
  let font: string | undefined;
  // Per open marked-content section, whether it is optional content; and how many of those are open.
  const optional: boolean[] = [];
  let optionalOpen = 0;
  const shownIn = new Map<number, number>();
  let coveredBefore = -1;
  for (const [i, op] of ops.entries()) {
    if (op.name === 'q') {
      modes.push(mode);
      states.push({ ctm, plain, font });
    } else if (op.name === 'Q') {
      mode = modes.pop() ?? initialRenderMode;
      ({ ctm, plain, font } = states.pop() ?? { ctm: [1, 0, 0, 1, 0, 0], plain: false, font: undefined });
    } else if (op.name === 'cm') {
      const m = op.operands.map((span) => Number(text(span)));
      if (m.length === 6 && m.every(Number.isFinite)) ctm = multiply(m as Matrix, ctm);
      else plain = false;
    } else if (op.name === 'gs' || op.name === 'W' || op.name === 'W*') plain = false;
    else if (op.name === 'BMC' || op.name === 'BDC') {
      const oc = op.operands.some((span) => text(span) === '/OC');
      optional.push(oc);
      if (oc) optionalOpen++;
    } else if (op.name === 'EMC' && optional.pop()) optionalOpen--;
    else if (op.name === 'Tr' && NUMBER.test(lastOperand(op))) mode = Number.parseFloat(lastOperand(op));
    else if (op.name === 'Tf') font = op.operands.length === 2 ? text(op.operands[0]) : undefined;
    else if (op.name === 'BT') current = objects.push({ bt: i, et: -1, clips: false }) - 1;
    else if (op.name === 'Do') {
      const name = lastOperand(op).replace(/^\//, '');
      draws.push({ name, renderMode: mode });
      if (covers && plain && !optionalOpen && coveredBefore < 0 && covers({ name, ctm })) coveredBefore = i;
    }
    objectOf[i] = current;
    const object = objects[current];
    if (object && mode >= FIRST_CLIP_MODE) object.clips = true;
    if (op.name === 'ET' && object) {
      object.et = i;
      current = -1;
      // Text in modes 4-7 adds its glyphs to the clip at ET: a later draw may show only through them.
      if (object.clips) plain = false;
    }
    if (TEXT_SHOW.has(op.name) && mode === INVISIBLE) invisible.add(i);
    // pdf.js paints Type 3 glyphs in clip-only mode too: such text paints, and clips, as in mode 4.
    else if (TEXT_SHOW.has(op.name))
      shownIn.set(i, mode === CLIP_ONLY && type3Font(font) ? FIRST_CLIP_MODE : mode);
  }
  // Filled or stroked text under the covering draw is hidden as surely as mode 3 text.
  for (const [i, shown] of shownIn) if (i < coveredBefore && shown >= 0 && shown <= 2) invisible.add(i);
  clipOnlyText(ops, objects, objectOf, shownIn, invisible);

  // Backward: an invisible show can go unless a kept show on the same line starts where it ends.
  // Td, TD, Tm, T*, ' and " start from the line matrix and BT resets everything, so they cut the chain.
  const removable = new Set<number>();
  let penNeeded = false;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i] as Op;
    if (op.name === 'BT' || op.name === 'ET' || TEXT_POSITION.has(op.name)) penNeeded = false;
    if (!TEXT_SHOW.has(op.name)) continue;
    if (invisible.has(i) && !penNeeded && (op.name !== '"' || quoteOperands(op, text))) removable.add(i);
    else penNeeded = true;
    if (op.name === "'" || op.name === '"') penNeeded = false;
  }
  if (!removable.size) {
    return { bytes: null, textRemains: textRemains(ops, objects, new Set(), new Map()), draws };
  }

  // Text objects left with no text are dropped, unless ET could change the clip or a TD is malformed.
  const dropped = new Set<number>();
  for (const [k, object] of objects.entries()) {
    if (object.et < 0 || object.clips) continue;
    const inside = ops.slice(object.bt, object.et + 1);
    const empty = inside.every((op, j) => !TEXT_SHOW.has(op.name) || removable.has(object.bt + j));
    const tdOk = inside.every((op) => op.name !== 'TD' || numbers(op, text, 2));
    if (empty && tdOk) dropped.add(k);
  }

  // What happens to each operator: removed (''), replaced, or (for dropped text objects) text state
  // settings that stay only if something later sees them.
  const edits = new Map<number, string>();
  const settings = new Map<number, Setting[]>();
  for (const [i, op] of ops.entries()) {
    const operand = (k: number) => text(op.operands[k]);
    if (dropped.has(objectOf[i] ?? -1)) {
      if (op.name === '"') {
        settings.set(i, [setting('Tw', `${operand(0)} Tw`), setting('Tc', `${operand(1)} Tc`)]);
      } else if (op.name === 'TD') {
        settings.set(i, [setting('TL', `${negate(operand(1))} TL`)]); // TD also sets the leading to -ty
      } else if (isTextState(op.name)) {
        settings.set(i, [setting(op.name, null)]);
      } else if (
        op.name === 'BT' ||
        op.name === 'ET' ||
        TEXT_POSITION.has(op.name) ||
        TEXT_SHOW.has(op.name)
      ) {
        edits.set(i, '');
      }
    } else if (removable.has(i)) {
      // ' and " also move to the next line (and " sets word and character spacing): keep that.
      if (op.name === "'") edits.set(i, 'T*');
      else if (op.name === '"') edits.set(i, `${operand(0)} Tw ${operand(1)} Tc T*`);
      else edits.set(i, '');
    }
  }

  // Backward liveness of the text state: a setting from a dropped text object stays if a kept show,
  // T* (it reads the leading) or a form drawn later sees it before it is replaced or undone by Q.
  const pairs = matchedSaves(ops);
  const live = new Set<TextParam>();
  const saved: Set<TextParam>[] = [];
  const seeAll = () => TEXT_STATE.forEach((p) => live.add(p));
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i] as Op;
    const own = settings.get(i);
    const edit = edits.get(i);
    if (op.name === 'Q' && pairs.has(i)) {
      saved.push(new Set(live));
      live.clear();
    } else if (op.name === 'q' && pairs.has(i)) {
      saved.pop()?.forEach((p) => live.add(p));
    } else if (own) {
      for (const s of [...own].reverse()) {
        s.keep = live.has(s.param);
        live.delete(s.param);
      }
    } else if (edit === undefined) {
      if (TEXT_SHOW.has(op.name) || op.name === 'T*' || (op.name === 'Do' && drawsForm(lastOperand(op))))
        seeAll();
      if (op.name === '"') ['Tw', 'Tc'].forEach((p) => live.delete(p as TextParam));
      if (op.name === 'TD') live.delete('TL');
      if (isTextState(op.name)) live.delete(op.name);
    } else if (edit) {
      seeAll(); // a replacement ends in T*
      if (op.name === '"') ['Tw', 'Tc'].forEach((p) => live.delete(p as TextParam));
    }
  }

  // Rewrite. Every edit is padded with spaces so neighbouring tokens never run together.
  const pieces: Uint8Array[] = [];
  let keepFrom = 0;
  for (const [i, op] of ops.entries()) {
    const own = settings.get(i);
    let replacement = edits.get(i);
    if (own) {
      if (own.length === 1 && own[0]?.text === null) {
        if (own[0].keep) continue;
        replacement = '';
      } else {
        replacement = own.flatMap((s) => (s.keep && s.text ? [s.text] : [])).join(' ');
      }
    }
    if (replacement === undefined) continue;
    pieces.push(bytes.subarray(keepFrom, op.start), ascii(replacement ? ` ${replacement} ` : ' '));
    keepFrom = op.end;
  }
  pieces.push(bytes.subarray(keepFrom));
  const out = concat(pieces);

  // Fail-safe: everything that is not text must be exactly as it was, or the original stays.
  const after = tokenize(out);
  if (!after || skeleton(after, out) !== skeleton(ops, bytes))
    return { bytes: null, textRemains: true, draws };
  return { bytes: out, textRemains: textRemains(ops, objects, dropped, settings, removable), draws };
}

/** Convenience wrapper: the cleaned stream, or `null` when nothing changed. */
export function stripInvisibleTextOps(bytes: Uint8Array, initialRenderMode = 0): Uint8Array | null {
  return stripInvisibleText(bytes, initialRenderMode).bytes;
}

function setting(param: TextParam, text: string | null): Setting {
  return { param, text, keep: true };
}

/**
 * Clip-only text (mode 7) whose clip nothing is painted through (ADR 34): from the ET that sets the
 * clip to the Q that undoes it (the end of the stream if none does, which a form's own end or the q/Q
 * that assembly wraps a page's content in also bounds), no fill, stroke, shading, image, XObject or
 * text that paints. Its shows count as invisible, and its text object no longer counts as clipping,
 * so it is dropped when nothing else is left in it.
 */
function clipOnlyText(
  ops: readonly Op[],
  objects: TextObject[],
  objectOf: readonly number[],
  shownIn: ReadonlyMap<number, number>,
  invisible: Set<number>,
): void {
  // The clip-only shows of each text object.
  const clipOnly = new Map<number, number[]>();
  for (const [i, mode] of shownIn) {
    const k = objectOf[i] ?? -1;
    if (mode !== CLIP_ONLY || k < 0) continue;
    const shows = clipOnly.get(k);
    if (shows) shows.push(i);
    else clipOnly.set(k, [i]);
  }
  if (!clipOnly.size) return;
  // The first painting operator at or after each one, and the Q matching each q.
  const nextPaint: number[] = Array(ops.length + 1).fill(ops.length);
  for (let i = ops.length - 1; i >= 0; i--) {
    const mode = shownIn.get(i);
    const paints =
      PAINTING.has((ops[i] as Op).name) || (mode !== undefined && mode !== INVISIBLE && mode !== CLIP_ONLY);
    nextPaint[i] = paints ? i : (nextPaint[i + 1] as number);
  }
  const closes = new Map<number, number>();
  const openAt: (number | undefined)[] = [];
  const open: number[] = [];
  for (const [i, op] of ops.entries()) {
    openAt[i] = open.at(-1);
    if (op.name === 'q') open.push(i);
    else if (op.name === 'Q') {
      const q = open.pop();
      if (q !== undefined) closes.set(q, i);
    }
  }
  for (const [k, shows] of clipOnly) {
    const object = objects[k] as TextObject;
    if (object.et < 0) continue;
    const q = openAt[object.et];
    const end = q === undefined ? ops.length : (closes.get(q) ?? ops.length);
    if ((nextPaint[object.et + 1] as number) < end) continue; // something is painted through the clip
    for (const i of shows) invisible.add(i);
    object.clips = false;
  }
}

/** `m` applied after `ctm`: the CTM after `m cm`. */
function multiply(m: Matrix, ctm: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = ctm;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

/** Is any text left: a show, a text object or a font selection? */
function textRemains(
  ops: readonly Op[],
  objects: readonly TextObject[],
  dropped: ReadonlySet<number>,
  settings: ReadonlyMap<number, Setting[]>,
  removable: ReadonlySet<number> = new Set(),
): boolean {
  return (
    objects.some((_, k) => !dropped.has(k)) ||
    ops.some(
      (op, i) =>
        (TEXT_SHOW.has(op.name) && !removable.has(i)) ||
        (op.name === 'Tf' && (settings.get(i)?.[0]?.keep ?? true)),
    )
  );
}

/** Indexes of q and Q operators that pair up (an unmatched Q is treated as doing nothing). */
function matchedSaves(ops: readonly Op[]): Set<number> {
  const pairs = new Set<number>();
  const open: number[] = [];
  for (const [i, op] of ops.entries()) {
    if (op.name === 'q') open.push(i);
    else if (op.name === 'Q') {
      const q = open.pop();
      if (q !== undefined) pairs.add(q).add(i);
    }
  }
  return pairs;
}

/** `aw ac string "` */
function quoteOperands(op: Op, text: (s: Span | undefined) => string): boolean {
  const [aw = '', ac = '', string = ''] = op.operands.map((s) => text(s));
  return op.operands.length === 3 && NUMBER.test(aw) && NUMBER.test(ac) && /^(\(|<(?!<))/.test(string);
}

function numbers(op: Op, text: (s: Span | undefined) => string, count: number): boolean {
  return op.operands.length === count && op.operands.every((s) => NUMBER.test(text(s)));
}

function negate(n: string): string {
  if (n.startsWith('-')) return n.slice(1);
  return `-${n.startsWith('+') ? n.slice(1) : n}`;
}

/** Every non-text operator with its operands, and every inline image byte for byte. */
function skeleton(ops: readonly Op[], b: Uint8Array): string {
  const parts: string[] = [];
  for (const op of ops) {
    if (TEXT_OPERATORS.has(op.name)) continue;
    if (op.name === 'BI') parts.push(latin1(b, op.start, op.end));
    else parts.push([...op.operands.map(([s, e]) => latin1(b, s, e)), op.name].join(' '));
  }
  return parts.join('\n');
}

/** Splits a content stream into operators; `null` when an inline image's end cannot be found for sure. */
export function tokenize(b: Uint8Array): Op[] | null {
  const ops: Op[] = [];
  let operands: Span[] = [];
  let i = 0;
  for (let t = nextToken(b, 0); t; t = nextToken(b, i)) {
    const [start, end] = t;
    i = end;
    const token = isRegular(b[start] ?? 0) ? latin1(b, start, end) : '';
    if (!token || NUMBER.test(token) || ['true', 'false', 'null'].includes(token)) {
      operands.push(t);
      continue;
    }
    const op: Op = { name: token, start: operands[0]?.[0] ?? start, end, operands };
    operands = [];
    if (token === 'BI') {
      op.end = i = inlineImageEnd(b, end);
      if (op.end < 0) return null;
    }
    ops.push(op);
  }
  return ops;
}

/** The next token at or after `i` (whitespace and comments skipped), or `null` at the end. */
function nextToken(b: Uint8Array, i: number): Span | null {
  const n = b.length;
  for (;;) {
    while (i < n && isWhitespace(b[i] ?? 0)) i++;
    if (i >= n) return null;
    if (b[i] !== 37) break;
    while (i < n && b[i] !== 10 && b[i] !== 13) i++; // % comment to end of line
  }
  const start = i;
  const c = b[i] ?? 0;
  if (c === 40) {
    // (literal string) with nesting and backslash escapes
    let depth = 1;
    i++;
    while (i < n && depth > 0) {
      const d = b[i];
      if (d === 92) {
        i += 2;
        continue;
      }
      if (d === 40) depth++;
      else if (d === 41) depth--;
      i++;
    }
    return [start, Math.min(i, n)];
  }
  if (c === 60) {
    // << dictionary start, or <hex string>
    if (b[i + 1] === 60) return [start, i + 2];
    while (i < n && b[i] !== 62) i++;
    return [start, Math.min(i + 1, n)];
  }
  if (c === 62) return [start, b[i + 1] === 62 ? i + 2 : i + 1];
  if (c === 47) {
    // /Name
    i++;
    while (i < n && isRegular(b[i] ?? 0)) i++;
    return [start, i];
  }
  if (isDelimiter(c)) return [start, i + 1]; // [ ] { } and a stray )
  while (i < n && isRegular(b[i] ?? 0)) i++;
  return [start, i];
}

/**
 * Where an inline image ends (one past its EI), given the position just after BI; -1 when unsure.
 * Image data is binary and may contain the bytes "EI", so its length is computed from the image
 * dictionary when it can be (/L, or unfiltered size), and otherwise an EI must be followed by what
 * looks like ordinary content-stream syntax.
 */
function inlineImageEnd(b: Uint8Array, from: number): number {
  const dict = new Map<string, string[]>();
  let key: string | null = null;
  let value: string[] = [];
  let depth = 0;
  let i = from;
  for (;;) {
    const t = nextToken(b, i);
    if (!t) return -1;
    i = t[1];
    const s = latin1(b, t[0], t[1]);
    if (depth === 0 && s === 'ID') break;
    if (key === null) {
      if (!s.startsWith('/')) return -1;
      key = s.slice(1);
      continue;
    }
    if (s === '[' || s === '<<') depth++;
    else if (s === ']' || s === '>>') depth--;
    value.push(s);
    if (depth <= 0) {
      dict.set(key, value);
      key = null;
      value = [];
      depth = 0;
    }
  }
  if (!isWhitespace(b[i] ?? 0)) return -1;
  const data = i + 1; // ID is followed by exactly one whitespace byte

  const entry = (...keys: string[]) => keys.map((k) => dict.get(k)).find((v) => v !== undefined);
  const number = (...keys: string[]) => {
    const v = entry(...keys);
    return v?.length === 1 && NUMBER.test(v[0] ?? '') ? Number(v[0]) : Number.NaN;
  };
  const filters = (entry('F', 'Filter') ?? []).filter((s) => s.startsWith('/'));
  const declared = number('L', 'Length');
  if (Number.isInteger(declared) && declared >= 0) return eiAt(b, data + declared);
  if (!filters.length) {
    const mask = entry('IM', 'ImageMask')?.[0] === 'true';
    const bpc = mask ? 1 : number('BPC', 'BitsPerComponent');
    const colors = mask ? 1 : components(entry('CS', 'ColorSpace'));
    const width = number('W', 'Width');
    const height = number('H', 'Height');
    const size = height * Math.ceil((width * colors * bpc) / 8);
    if (Number.isInteger(size) && size >= 0) return eiAt(b, data + size);
  } else if (filters[0] === '/AHx' || filters[0] === '/ASCIIHexDecode') {
    const end = b.indexOf(62, data); // >
    return end < 0 ? -1 : eiAt(b, end + 1);
  } else if (filters[0] === '/A85' || filters[0] === '/ASCII85Decode') {
    for (let k = data; k < b.length - 1; k++) if (b[k] === 126 && b[k + 1] === 62) return eiAt(b, k + 2); // ~>
    return -1;
  }
  // Compressed binary data of unknown length: the first EI must be followed by plausible content.
  for (let k = data; k < b.length - 1; k++) {
    if (b[k] === 69 && b[k + 1] === 73 && isWhitespace(b[k - 1] ?? 0) && !isRegular(b[k + 2] ?? 32)) {
      return looksLikeContent(b, k + 2) ? k + 2 : -1;
    }
  }
  return -1;
}

/** One past the EI expected at `pos` (after optional whitespace), or -1. */
function eiAt(b: Uint8Array, pos: number): number {
  while (pos < b.length && isWhitespace(b[pos] ?? 0)) pos++;
  return b[pos] === 69 && b[pos + 1] === 73 && !isRegular(b[pos + 2] ?? 32) ? pos + 2 : -1;
}

/** Do the next few tokens look like content-stream syntax (not image bytes)? */
function looksLikeContent(b: Uint8Array, from: number): boolean {
  let i = from;
  for (let count = 0; count < 8; count++) {
    const t = nextToken(b, i);
    if (!t) return true;
    i = t[1];
    for (let k = t[0]; k < t[1] && b[t[0]] !== 40; k++) {
      const c = b[k] ?? 0;
      if (c > 126 || (c < 32 && !isWhitespace(c))) return false;
    }
    const s = latin1(b, t[0], t[1]);
    if (!isRegular(b[t[0]] ?? 0) || NUMBER.test(s) || ['true', 'false', 'null'].includes(s)) continue;
    if (!OPERATORS.has(s)) return false;
    if (s === 'BI') return true; // the next image's data is its own business
  }
  return true;
}

function components(cs: string[] | undefined): number {
  if (cs?.[0] === '[') return cs[1] === '/I' || cs[1] === '/Indexed' ? 1 : Number.NaN;
  const name = cs?.length === 1 ? cs[0] : undefined;
  if (name === '/G' || name === '/DeviceGray') return 1;
  if (name === '/RGB' || name === '/DeviceRGB') return 3;
  if (name === '/CMYK' || name === '/DeviceCMYK') return 4;
  return Number.NaN; // a named colour space from the resources: size unknown here
}

export function latin1(b: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let k = start; k < end; k++) s += String.fromCharCode(b[k] ?? 0);
  return s;
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let k = 0; k < s.length; k++) out[k] = s.charCodeAt(k);
  return out;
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
