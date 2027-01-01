// Scoring for the accuracy benchmark. Pure functions, no I/O.
//
// Normalisation rules (published in BENCHMARK.md) are applied to both the OCR output and the
// ground truth before comparing, so the score reflects reading errors, not typography:
//   1. Unicode NFKC (expands ligatures such as "fi")
//   2. Curly quotes -> straight; all dash variants -> "-"; ellipsis -> "..."
//   3. A hyphen at a line end followed by a lowercase letter is joined ("exam-\nple" -> "example")
//   4. Whitespace before . , ; : ? ! removed (old typesetting spaced these: "it ?")
//   5. Arabic-script vowel marks (harakat, tanwin, shadda, sukun, superscript alef) and the tatweel
//      removed: writing leaves them out at will, and nobody types them to search
//   6. Whitespace next to a Chinese or Japanese character removed: those scripts don't space words
//   7. All whitespace collapsed to single spaces; trimmed. Case is kept.

const PUNCTUATION: [RegExp, string][] = [
  [/[‘’‚‛′]/g, "'"],
  [/[“”„‟″]/g, '"'],
  [/[‐‑‒–—―−]/g, '-'],
  [/…/g, '...'],
  [/­/g, ''], // soft hyphen
];
/** Fathatan to sukun, superscript alef, tatweel. Not hamza or madda above (U+0653-0655): letters need them. */
const ARABIC_MARKS = /[\u064B-\u0652\u0670\u0640]/g;
const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F`;
const CJK_SPACE = new RegExp(`(?<=[${CJK}])\\s+|\\s+(?=[${CJK}])`, 'gu');

export function normalize(text: string): string {
  let t = text.normalize('NFKC');
  for (const [pattern, replacement] of PUNCTUATION) t = t.replace(pattern, replacement);
  t = t.replace(/(\p{Ll})-\s*\n\s*(\p{Ll})/gu, '$1$2');
  t = t.replace(/\s+([.,;:?!])/g, '$1');
  t = t.replace(ARABIC_MARKS, '');
  t = t.replace(CJK_SPACE, '');
  return t.replace(/\s+/g, ' ').trim();
}

/** Levenshtein distance between two sequences (two-row dynamic programming). */
export function editDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = new Uint32Array(b.length + 1);
  let current = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] as number) + (ai === b[j - 1] ? 0 : 1);
      const deletion = (previous[j] as number) + 1;
      const insertion = (current[j - 1] as number) + 1;
      current[j] = Math.min(substitution, deletion, insertion);
    }
    [previous, current] = [current, previous];
  }
  return previous[b.length] as number;
}

export interface PageScore {
  /** Character edits needed to turn the output into the reference. */
  charErrors: number;
  refChars: number;
  wordErrors: number;
  refWords: number;
}

/** `words`: false for text written without spaces between words (Chinese), which has no word count. */
export function scorePage(output: string, reference: string, words = true): PageScore {
  const out = normalize(output);
  const ref = normalize(reference);
  const outWords = out && words ? out.split(' ') : [];
  const refWords = ref && words ? ref.split(' ') : [];
  return {
    charErrors: editDistance(Array.from(out), Array.from(ref)),
    refChars: Array.from(ref).length,
    wordErrors: words ? editDistance(outWords, refWords) : 0,
    refWords: refWords.length,
  };
}

export interface Rates {
  /** Character error rate, in percent. */
  cer: number;
  /** Word error rate, in percent; null without words to count (Chinese). */
  wer: number | null;
  pages: number;
}

/** Micro-averaged rates: total edits / total reference length (stable across page lengths). */
export function aggregate(scores: readonly PageScore[]): Rates {
  const sum = (key: keyof PageScore) => scores.reduce((s, p) => s + p[key], 0);
  const refChars = sum('refChars');
  const refWords = sum('refWords');
  return {
    cer: refChars ? round((sum('charErrors') / refChars) * 100) : 0,
    wer: refWords ? round((sum('wordErrors') / refWords) * 100) : null,
    pages: scores.length,
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A category fails the gate if its error rate rises by more than this many percentage points. */
export const TOLERANCE = 0.1;

export interface GatedScores {
  ocr: Rates;
  layer: Rates;
}

/**
 * Categories whose OCR or text-layer error rate rose by more than `tolerance` percentage points
 * against the baseline. A category in the baseline but missing from the current run also fails.
 */
export function findRegressions(
  baseline: Record<string, GatedScores>,
  current: Record<string, GatedScores>,
  tolerance: number,
): string[] {
  const regressions: string[] = [];
  for (const [id, before] of Object.entries(baseline)) {
    const now = current[id];
    if (!now) {
      regressions.push(`${id}: missing from this run`);
      continue;
    }
    for (const kind of ['ocr', 'layer'] as const) {
      const delta = Math.round((now[kind].cer - before[kind].cer) * 100) / 100;
      if (delta > tolerance) regressions.push(`${id} ${kind} CER ${before[kind].cer}% -> ${now[kind].cer}%`);
    }
  }
  return regressions;
}
