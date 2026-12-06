// Finding a word in a page's text, for the comparison's find box (compare.ts, ADR 49). The pages on
// screen are searched in their text layers and the others in core's readText, which holds the same
// text; both go through this module, so a page's count and its highlights always agree. Pure: no DOM.
//
// The rules, as a reader's find works:
// - Case is ignored, and text is compared in NFKC (ligatures, full-width letters and the like match
//   their plain forms). Format characters, variation selectors and the Arabic tatweel are left out.
// - Runs of whitespace, line breaks included, are one space. Whitespace beside a Chinese or Japanese
//   character is dropped: pdf.js puts line breaks between the characters of vertical text, and OCR
//   spaces between those of horizontal text, where a reader sees one word.
// - Accents and other marks of Latin, Greek and Cyrillic letters, and Hebrew and Arabic vowel points,
//   are ignored unless the query has some of its own: "resume" finds "résumé", "résumé" only itself.
//   The marks that make up Indic, Thai or Japanese letters (vowel signs, viramas, dakuten) always count.
// - A match never ends inside a letter: "क" does not find the start of "कि".
// - A phrase in a right-to-left script is also looked for with its words in the order pdf.js lists
//   them: as they stand on the page, from left to right.
// - Matches don't overlap, as in a browser's find: "aa" is found once in "aaa".

/** What to look for, made comparable with fold. */
export interface Needle {
  /** The query, folded, with no space at either end. */
  readonly text: string;
  /** The query has marks (accents, points) of its own: match them exactly instead of ignoring them. */
  readonly marks: boolean;
  /** A right-to-left phrase with its words in the order they stand on the page; null if not one. */
  readonly reversed: string | null;
}

/** Text folded for finding. */
export interface Folded {
  readonly text: string;
  /** Whether any mark was left out (always false when marks are kept): if not, both ways fold alike. */
  readonly stripped: boolean;
  /**
   * For each UTF-16 unit of `text`, where the source characters it came from start and end. Only with
   * `map`; otherwise empty.
   */
  readonly from: readonly number[];
  readonly to: readonly number[];
}

/**
 * Marks left out unless the query has some: the general combining diacritics (Latin, Greek, Cyrillic
 * and others), Hebrew points and cantillation, and Arabic vowel signs and Quranic marks.
 */
const OPTIONAL_MARK =
  '\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f\\u0591-\\u05bd\\u05bf\\u05c1\\u05c2' +
  '\\u05c4\\u05c5\\u05c7\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06dc\\u06df-\\u06e4\\u06e7\\u06e8\\u06ea-\\u06ed';
const OPTIONAL_MARKS = new RegExp(`[${OPTIONAL_MARK}]`, 'gu');
const HAS_OPTIONAL_MARK = new RegExp(`[${OPTIONAL_MARK}]`, 'u');
/** Continues the letter before it: a combining mark, or a Hangul vowel or final consonant jamo. */
const CONTINUES = /[\p{M}\u1160-\u11ff]/u;
/**
 * Not there for finding: format characters (soft hyphens, zero-width joiners, direction marks, the byte
 * order mark), variation selectors (which pick a glyph, as for emoji or Han variants) and the Arabic
 * tatweel.
 */
const IGNORED = /[\p{Cf}\u0640\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/u;
const SPACE = /\s/u;
/** Chinese and Japanese: written without spaces between words (Korean has them, so isn't here). */
const CJK = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}]/u;
/** Right-to-left letters: Hebrew to Arabic Extended-A, their presentation forms, and the SMP blocks. */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const LETTER = /\p{L}/u;

/** Folded letters, by letter and way of folding: pages repeat the same few hundred letters. */
const cache = [new Map<string, string>(), new Map<string, string>()];

/** One letter (a character and the marks on it), folded: NFKC, marks left out or not, lower case. */
function foldLetter(letter: string, marks: boolean): string {
  const memo = cache[marks ? 1 : 0] as Map<string, string>;
  let folded = memo.get(letter);
  if (folded !== undefined) return folded;
  let s = letter.normalize('NFKD');
  if (!marks) s = s.replace(OPTIONAL_MARKS, '');
  // toLowerCase, plus the full case folding it lacks: a final sigma is a sigma, a sharp s is ss.
  folded = s.normalize('NFC').toLowerCase().replace(/ς/g, 'σ').replace(/ß/g, 'ss');
  if (memo.size > 20_000) memo.clear();
  memo.set(letter, folded);
  return folded;
}

const isContinuing = (code: number) => code >= 0x300 && CONTINUES.test(String.fromCodePoint(code));

const isSpace = (point: number, unit: string) =>
  point <= 0x20 ? point === 0x20 || (point >= 0x09 && point <= 0x0d) : point >= 0x80 && SPACE.test(unit);

/**
 * `source` made comparable: see the rules at the top. With `map`, also where each unit of the result
 * came from, to put highlights on the source.
 */
export function fold(source: string, marks: boolean, map = false): Folded {
  const from: number[] = [];
  const to: number[] = [];
  let text = '';
  let stripped = false;
  /** A run of whitespace waiting to be written as one space, from where to where in `source`. */
  let spaceStart = -1;
  let spaceEnd = -1;
  let lastCjk = false;
  const length = source.length;
  let i = 0;
  while (i < length) {
    const start = i;
    const code = source.codePointAt(i) as number;
    i += code > 0xffff ? 2 : 1;
    while (i < length) {
      const next = source.codePointAt(i) as number;
      if (!isContinuing(next)) break;
      i += next > 0xffff ? 2 : 1;
    }
    let folded: string;
    if (i - start === 1 && code < 0x80) {
      // Plain ASCII, most of most pages: no normalising needed.
      folded = code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : (source[start] as string);
    } else {
      const letter = source.slice(start, i);
      folded = foldLetter(letter, marks);
      // Folding with and without marks differs only where marks were left out.
      if (!marks && !stripped && folded !== foldLetter(letter, true)) stripped = true;
    }
    for (const unit of folded) {
      const point = unit.codePointAt(0) as number;
      // Before spaces: the byte order mark is a format character, though JavaScript's \s matches it.
      if (point >= 0x80 && IGNORED.test(unit)) continue;
      if (isSpace(point, unit)) {
        if (spaceStart < 0) spaceStart = start;
        spaceEnd = i;
        continue;
      }
      const cjk = point >= 0x2e80 && CJK.test(unit);
      if (spaceStart >= 0) {
        if (text && !lastCjk && !cjk) {
          text += ' ';
          if (map) {
            from.push(spaceStart);
            to.push(spaceEnd);
          }
        }
        spaceStart = -1;
      }
      text += unit;
      if (map) {
        for (let k = 0; k < unit.length; k++) {
          from.push(start);
          to.push(i);
        }
      }
      lastCjk = cjk;
    }
  }
  return { text, stripped, from, to };
}

/** The query as a Needle, or null when there is nothing to find (empty, or only spaces). */
export function needle(query: string): Needle | null {
  const marks = HAS_OPTIONAL_MARK.test(query.normalize('NFKD'));
  const { text } = fold(query, marks);
  if (!text) return null;
  return { text, marks, reversed: pageOrder(text) };
}

/**
 * A right-to-left phrase's words as pdf.js lists them: in the order they stand on the page, left to
 * right. Words in a left-to-right script inside it keep their own order, as they do on the page.
 */
function pageOrder(text: string): string | null {
  if (!RTL.test(text) || !text.includes(' ')) return null;
  const runs: string[][] = [];
  let leftToRight: string[] | null = null;
  for (const word of text.split(' ')) {
    if (LETTER.test(word) && !RTL.test(word)) {
      if (!leftToRight) runs.push((leftToRight = []));
      leftToRight.push(word);
    } else {
      leftToRight = null;
      runs.push([word]);
    }
  }
  const reversed = runs
    .reverse()
    .map((run) => run.join(' '))
    .join(' ');
  return reversed === text ? null : reversed;
}

/** Where `text` occurs in `hay`, left to right, without overlaps and never ending inside a letter. */
function occurrences(hay: string, text: string): [number, number][] {
  const found: [number, number][] = [];
  let at = hay.indexOf(text);
  while (at >= 0) {
    const end = at + text.length;
    if (end < hay.length && isContinuing(hay.codePointAt(end) as number)) {
      at = hay.indexOf(text, at + 1);
      continue;
    }
    found.push([at, end]);
    at = hay.indexOf(text, end);
  }
  return found;
}

/**
 * The matches of `needle` in folded text `hay`: [start, end) in `hay`, in order, none overlapping. A
 * right-to-left phrase found in both orders at once counts once.
 */
export function findMatches(hay: string, needle: Needle): [number, number][] {
  const found = occurrences(hay, needle.text);
  if (!needle.reversed) return found;
  const all = [...found, ...occurrences(hay, needle.reversed)].sort((a, b) => a[0] - b[0]);
  const kept: [number, number][] = [];
  for (const match of all) {
    if (!kept.length || match[0] >= (kept.at(-1) as [number, number])[1]) kept.push(match);
  }
  return kept;
}

/** Whether two queries look for the same thing (typing a space at the end changes nothing). */
export function sameNeedle(a: Needle | null, b: Needle | null): boolean {
  return a === b || (a !== null && b !== null && a.text === b.text && a.marks === b.marks);
}
