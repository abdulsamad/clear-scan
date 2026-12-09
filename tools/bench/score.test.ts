import { describe, expect, it } from 'vitest';
import { aggregate, editDistance, findRegressions, normalize, scorePage } from './score';

describe('normalize', () => {
  it('collapses whitespace and trims', () => {
    expect(normalize('  a\n\nb\t c ')).toBe('a b c');
  });
  it('maps typographic punctuation to ASCII and expands ligatures', () => {
    expect(normalize('“It’s” — done… ﬁne')).toBe('"It\'s" - done... fine');
  });
  it('drops the space old typesetting put before punctuation', () => {
    expect(normalize('it ? yes ; no : fine !')).toBe('it? yes; no: fine!');
  });
  it('joins words hyphenated across a line break, but not real hyphens', () => {
    expect(normalize('exam-\nple and well-known')).toBe('example and well-known');
  });
  it('drops Arabic vowel marks and the tatweel, but keeps letters with a hamza', () => {
    expect(normalize('رُبِّيَ كتـــاب')).toBe('ربي كتاب');
    expect(normalize('مسئلہ')).toBe('مسئلہ'); // U+0626, yeh with hamza above
    expect(normalize('\u06cc\u0654')).toBe('\u06cc\u0654'); // a hamza written apart stays too
  });
  it('drops whitespace next to Chinese characters, not between other words', () => {
    expect(normalize('我在年 青时候\n也曾经， 做过')).toBe('我在年青时候也曾经,做过');
    expect(normalize('到 S 门去')).toBe('到S门去');
    expect(normalize('S door, 1920')).toBe('S door, 1920');
  });
});

describe('editDistance', () => {
  it('matches known values', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', 'abc')).toBe(0);
    expect(editDistance(['a', 'b'], ['b'])).toBe(1);
  });
});

describe('scorePage', () => {
  it('scores a perfect read as zero errors', () => {
    expect(scorePage('Hello  world\n', 'Hello world')).toEqual({
      charErrors: 0,
      refChars: 11,
      wordErrors: 0,
      refWords: 2,
    });
  });
  it('counts character and word errors', () => {
    const s = scorePage('Hel1o world', 'Hello world');
    expect(s.charErrors).toBe(1);
    expect(s.wordErrors).toBe(1);
  });
  it('treats empty output as all deletions', () => {
    expect(scorePage('', 'abc def').charErrors).toBe(7);
  });
  it('counts no words for text written without spaces', () => {
    expect(scorePage('我在年轻', '我在年青', false)).toEqual({
      charErrors: 1,
      refChars: 4,
      wordErrors: 0,
      refWords: 0,
    });
  });
});

describe('aggregate', () => {
  it('micro-averages across pages', () => {
    const rates = aggregate([
      { charErrors: 1, refChars: 100, wordErrors: 1, refWords: 20 },
      { charErrors: 9, refChars: 900, wordErrors: 0, refWords: 180 },
    ]);
    expect(rates).toEqual({ cer: 1, wer: 0.5, pages: 2 });
  });
  it('has no word error rate without words', () => {
    expect(aggregate([{ charErrors: 1, refChars: 4, wordErrors: 0, refWords: 0 }])).toEqual({
      cer: 25,
      wer: null,
      pages: 1,
    });
  });
});

describe('findRegressions', () => {
  const rates = (cer: number) => ({ cer, wer: 0, pages: 1 });
  const entry = (ocr: number, layer = ocr) => ({ ocr: rates(ocr), layer: rates(layer) });

  it('passes when scores are unchanged or better', () => {
    expect(findRegressions({ a: entry(2) }, { a: entry(1.5) }, 0.1)).toEqual([]);
  });
  it('allows changes within the tolerance', () => {
    expect(findRegressions({ a: entry(2) }, { a: entry(2.1) }, 0.1)).toEqual([]);
  });
  it('flags a worse OCR or text-layer score beyond the tolerance', () => {
    expect(findRegressions({ a: entry(2) }, { a: entry(2.11) }, 0.1)).toEqual([
      'a ocr CER 2% -> 2.11%',
      'a layer CER 2% -> 2.11%',
    ]);
    expect(findRegressions({ a: entry(2, 2) }, { a: entry(2, 3) }, 0.1)).toEqual(['a layer CER 2% -> 3%']);
  });
  it('fails when a baseline category is missing, but ignores new ones', () => {
    expect(findRegressions({ a: entry(1) }, { b: entry(1) }, 0.1)).toEqual(['a: missing from this run']);
  });
});
