import { describe, expect, it } from 'vitest';
import { findMatches, fold, needle, sameNeedle } from '../src/find';

/** The source text of each match of `query` in `source`, as the highlights would cover it. */
function found(source: string, query: string): string[] {
  const n = needle(query);
  if (!n) return [];
  const folded = fold(source, n.marks, true);
  return findMatches(folded.text, n).map(([start, end]) =>
    source.slice(folded.from[start], folded.to[end - 1]),
  );
}

const count = (source: string, query: string) => found(source, query).length;

/**
 * A text layer as pdf.js builds it: one span per item, a line break after an item that ends a line.
 * Returns the layer's text and, for a match, the spans it starts and ends in and the offsets there.
 */
function layer(items: [string, boolean?][]) {
  let text = '';
  const spans: { start: number; text: string }[] = [];
  for (const [str, eol] of items) {
    spans.push({ start: text.length, text: str });
    text += str + (eol ? '\n' : '');
  }
  const locate = (offset: number, end = false) => {
    const index = spans.findLastIndex((s) => (end ? s.start < offset : s.start <= offset));
    const span = spans[index] as { start: number };
    return { span: index, offset: offset - span.start };
  };
  return {
    text,
    ranges(query: string) {
      const n = needle(query);
      if (!n) return [];
      const folded = fold(text, n.marks, true);
      return findMatches(folded.text, n).map(([start, end]) => ({
        start: locate(folded.from[start] as number),
        end: locate(folded.to[end - 1] as number, true),
      }));
    },
  };
}

describe('needle', () => {
  it('has nothing to find in an empty or blank query', () => {
    expect(needle('')).toBeNull();
    expect(needle('   ')).toBeNull();
    expect(needle(' \n\t\u00a0 ')).toBeNull();
    expect(needle('\u200b\u00ad')).toBeNull(); // only invisible characters
  });

  it('trims and folds the query like page text', () => {
    expect(needle('  Quick   Brown ')).toEqual({ text: 'quick brown', marks: false, reversed: null });
    expect(sameNeedle(needle('fox'), needle('fox '))).toBe(true);
    expect(sameNeedle(needle('fox'), needle('Fox'))).toBe(true);
    expect(sameNeedle(needle('resume'), needle('résumé'))).toBe(false);
    expect(sameNeedle(null, null)).toBe(true);
    expect(sameNeedle(needle('a'), null)).toBe(false);
  });
});

describe('case and NFKC', () => {
  it('ignores case, in any script', () => {
    expect(count('The QUICK brown fox', 'quick')).toBe(1);
    expect(count('the quick brown fox', 'QUICK')).toBe(1);
    expect(count('ΟΔΟΣ', 'οδος')).toBe(1); // final sigma
    expect(count('ПРИВЕТ мир', 'привет')).toBe(1);
    expect(count('Straße', 'STRASSE')).toBe(1); // sharp s
    expect(count('İstanbul', 'istanbul')).toBe(1);
  });

  it('matches compatibility forms to their plain forms', () => {
    expect(found('the ﬁrst ﬂoor', 'first')).toEqual(['ﬁrst']); // ligature
    expect(found('ＡＢＣ１２３', 'abc123')).toEqual(['ＡＢＣ１２３']); // full-width
    expect(found('ｶﾀｶﾅ', 'カタカナ')).toEqual(['ｶﾀｶﾅ']); // half-width katakana
    expect(count('x² + 1', 'x2')).toBe(1);
  });
});

describe('whitespace', () => {
  it('treats any run of whitespace, line breaks included, as one space', () => {
    expect(found('quick  \t brown', 'quick brown')).toEqual(['quick  \t brown']);
    expect(found('jumps over\nthe lazy dog', 'over the')).toEqual(['over\nthe']);
    expect(count('over\u00a0the', 'over the')).toBe(1); // no-break space
    expect(count('over the', 'over   the')).toBe(1);
    expect(count('overthe', 'over the')).toBe(0);
  });

  it('leaves out invisible characters', () => {
    expect(found('docu\u00adment', 'document')).toEqual(['docu\u00adment']); // soft hyphen
    expect(count('zero\u200bwidth', 'zerowidth')).toBe(1);
    expect(count('a\u200e b', 'a b')).toBe(1); // direction mark beside a space
    // The byte order mark is a format character, though JavaScript's \s counts it as a space.
    expect(count('zero\ufeffwidth', 'zerowidth')).toBe(1);
    expect(count('zero\ufeffwidth', 'zero width')).toBe(0);
  });

  it('leaves out variation selectors, which only pick a glyph', () => {
    expect(found('\u845b\u{e0100}\u57ce', '\u845b\u57ce')).toEqual(['\u845b\u{e0100}\u57ce']); // an ideographic variant
    expect(count('I \u2764\ufe0f it', '\u2764')).toBe(1); // an emoji's presentation
    expect(count('I \u2764\ufe0f it', 'i \u2764 it')).toBe(1);
  });

  it('does not join a word broken by a hyphen at a line end (a known limit)', () => {
    expect(count('docu-\nment', 'document')).toBe(0);
    expect(count('docu-\nment', 'docu- ment')).toBe(1);
  });
});

describe('matches across spans', () => {
  // As this repo's OCR layers read in pdf.js: words and the spaces between them as separate items,
  // some words joined in one item, and a line break after the last item of each line.
  const ocr = layer([
    ['The'],
    [' '],
    ['quick brown'],
    [' '],
    ['fox jumps'],
    [' '],
    ['over'],
    [' '],
    ['the'],
    [' '],
    ['lazy dog.', true],
    ['Pack'],
    [' '],
    ['my'],
  ]);

  it('finds a phrase that crosses items and lines', () => {
    expect(ocr.ranges('jumps over the')).toEqual([
      { start: { span: 4, offset: 4 }, end: { span: 8, offset: 3 } },
    ]);
    expect(ocr.ranges('dog. pack')).toEqual([
      { start: { span: 10, offset: 5 }, end: { span: 11, offset: 4 } },
    ]);
    expect(ocr.ranges('quick')).toEqual([{ start: { span: 2, offset: 0 }, end: { span: 2, offset: 5 } }]);
  });

  it('finds a digital page whose lines end without a space', () => {
    const digital = layer([['The quick brown fox jumps over', true], ['the lazy dog.']]);
    expect(digital.ranges('over the')).toEqual([
      { start: { span: 0, offset: 26 }, end: { span: 1, offset: 3 } },
    ]);
  });

  it('does not invent a space between items written without one', () => {
    const joined = layer([['Garbage'], ['Layer']]);
    expect(joined.ranges('garbagelayer')).toHaveLength(1);
    expect(joined.ranges('garbage layer')).toHaveLength(0);
  });
});

describe('offsets when folding changes lengths', () => {
  it('maps a match back to its source characters', () => {
    // ﬁ is one character that folds to two; a decomposed é is two that fold to one.
    const source = 'ﬁne café ok';
    expect(found(source, 'fine')).toEqual(['ﬁne']);
    expect(found(source, 'cafe ok')).toEqual(['café ok']);
    expect(found(source, 'ne caf')).toEqual(['ne caf']);
    expect(found(source, 'i')).toEqual(['ﬁ']); // half a ligature highlights all of it
    expect(found('Straße hier', 'sse h')).toEqual(['ße h']);
  });

  it('keeps a whitespace run whole and maps letters outside the BMP', () => {
    expect(found('a \n\t b', 'a b')).toEqual(['a \n\t b']);
    expect(found('𝐀𝐁𝐂 def', 'abc d')).toEqual(['𝐀𝐁𝐂 d']); // mathematical bold, folded by NFKC
  });
});

describe('marks', () => {
  it('ignores accents unless the query has some', () => {
    expect(found('Le résumé du café', 'resume')).toEqual(['résumé']);
    expect(found('a resume, a résumé', 'résumé')).toEqual(['résumé']);
    expect(count('a resume, a résumé', 'resume')).toBe(2);
    expect(count('Việt Nam', 'viet nam')).toBe(1);
    expect(count('Ελλάδα', 'ελλαδα')).toBe(1);
    expect(needle('café')?.marks).toBe(true);
    expect(needle('cafe')?.marks).toBe(false);
  });

  it('says whether folding left any mark out', () => {
    expect(fold('plain text', false).stripped).toBe(false);
    expect(fold('ﬁne Ｆull', false).stripped).toBe(false);
    expect(fold('résumé', false).stripped).toBe(true);
    expect(fold('résumé', true).stripped).toBe(false);
  });

  it('keeps the marks that make up Indic letters', () => {
    expect(count('हिंदी भाषा में किताब', 'किताब')).toBe(1);
    expect(count('किताब', 'कताब')).toBe(0); // the vowel sign is part of the letter
    expect(count('कि', 'क')).toBe(0); // and a match never ends inside a letter
    expect(count('क ख', 'क')).toBe(1);
    expect(count('पढ़ना', 'पढ़ना')).toBe(1); // a precomposed nukta letter matches the decomposed one
  });

  it('keeps dakuten, so か and が differ', () => {
    expect(count('がっこう', 'かっこう')).toBe(0);
    expect(count('がっこう', 'がっこう')).toBe(1); // a combining dakuten composes
  });

  it('ignores Arabic vowel signs and the tatweel, and Hebrew points', () => {
    expect(count('كَتَبَ', 'كتب')).toBe(1);
    expect(count('ك\u0640ت\u0640ب', 'كتب')).toBe(1);
    expect(count('שָׁלוֹם', 'שלום')).toBe(1);
    expect(count('שלום', 'שָׁלוֹם')).toBe(0); // pointed query: points must match
  });
});

describe('right to left', () => {
  it('finds a word, and a phrase in its own or the page order', () => {
    // pdf.js lists the words of a right-to-left line as they stand, left to right; Arabic OCR even gets
    // a line break between them. Each word is spelled in reading order.
    const hebrew = 'העבודה בחדר השולחן על נמצא הספר';
    expect(count(hebrew, 'השולחן')).toBe(1);
    expect(found(hebrew, 'הספר נמצא')).toEqual(['נמצא הספר']);
    expect(found(hebrew, 'נמצא הספר')).toEqual(['נמצא הספר']);
    const arabic = 'النص\nعلى\nللتعرف';
    expect(found(arabic, 'على النص')).toEqual(['النص\nعلى']);
    expect(needle('على النص')?.reversed).toBe('النص على');
  });

  it('keeps a left-to-right run in its own order inside a right-to-left phrase', () => {
    expect(needle('שלום New York עולם')?.reversed).toBe('עולם new york שלום');
    expect(needle('קוד 4815162342')?.reversed).toBe('4815162342 קוד');
    expect(needle('hello world')?.reversed).toBeNull();
    expect(needle('שלום')?.reversed).toBeNull();
  });

  it('counts a phrase that reads the same both ways once', () => {
    expect(count('אבא גם אבא', 'אבא גם אבא')).toBe(1);
  });
});

describe('Chinese and Japanese', () => {
  it('ignores whitespace beside Chinese and Japanese characters', () => {
    // Vertical Japanese as pdf.js reads this repo's OCR layer: a line break after almost every character.
    const vertical = '吾\n輩\nは\n猫\nで\nある\n。\n名\n前\nは\nまだ\n無い\n。';
    expect(found(vertical, '名前は')).toEqual(['名\n前\nは']);
    expect(count(vertical, '吾輩は猫である')).toBe(1);
    expect(count('日 本 語', '日本語')).toBe(1);
    expect(count('日本語', '日 本 語')).toBe(1);
    expect(count('PDF 形式', 'PDF形式')).toBe(1);
    expect(count('中文 ', '中文')).toBe(1);
  });

  it('keeps spaces between Korean words', () => {
    expect(count('안녕 하세요', '안녕하세요')).toBe(0);
    expect(count('안녕  하세요', '안녕 하세요')).toBe(1);
  });
});

describe('overlapping and adjacent matches', () => {
  it('never overlaps, as a browser find', () => {
    expect(found('aaaa', 'aa')).toEqual(['aa', 'aa']);
    expect(count('aaa', 'aa')).toBe(1);
    expect(count('abab ab', 'ab')).toBe(3);
    expect(count('fox fox', 'fox fox')).toBe(1);
    expect(count('fox fox fox', 'fox fox')).toBe(1);
  });

  it('finds adjacent matches separately', () => {
    const n = needle('ab');
    expect(n && findMatches(fold('ababab', false).text, n)).toEqual([
      [0, 2],
      [2, 4],
      [4, 6],
    ]);
  });
});
