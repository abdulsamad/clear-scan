import { describe, expect, it } from 'vitest';
import {
  askForPages,
  defaultSamplePages,
  estimateTryMs,
  formatPageRanges,
  nextSamplePages,
  parsePageRanges,
  triedText,
} from '../src/sample';

describe('defaultSamplePages', () => {
  it('picks every page of a short file', () => {
    expect(defaultSamplePages(0)).toEqual([]);
    expect(defaultSamplePages(1)).toEqual([0]);
    expect(defaultSamplePages(3)).toEqual([0, 1, 2]);
  });

  it('skips the first page (often a cover) from four pages on', () => {
    expect(defaultSamplePages(4)).toEqual([1, 2, 3]);
    expect(defaultSamplePages(5)).toEqual([1, 2, 3]);
    expect(defaultSamplePages(6)).toEqual([1, 3, 4]);
  });

  it('spreads three pages through a long file: second, middle, second-to-last', () => {
    expect(defaultSamplePages(312)).toEqual([1, 156, 310]);
  });
});

describe('nextSamplePages', () => {
  it('fills in pages not tried yet, spread between those that were', () => {
    expect(nextSamplePages(6, new Set([1, 3, 4]))).toEqual([0, 2, 5]);
    expect(nextSamplePages(312, new Set([1, 156, 310]))).toEqual([78, 117, 233]);
  });

  it('has fewer when fewer are left, and none once all were tried', () => {
    expect(nextSamplePages(6, new Set([0, 1, 2, 3]))).toEqual([4, 5]);
    expect(nextSamplePages(2, new Set([0, 1]))).toEqual([]);
  });
});

describe('triedText', () => {
  it('names the pages, or counts them when the list is long', () => {
    expect(triedText([1])).toBe('Tried page 2');
    expect(triedText([1, 3, 4])).toBe('Tried pages 2, 4-5');
    expect(triedText(Array.from({ length: 12 }, (_, i) => i * 2))).toBe('Tried 12 pages');
  });
});

describe('parsePageRanges', () => {
  const pages = (text: string, count = 100) => {
    const parsed = parsePageRanges(text, count);
    return 'pages' in parsed ? parsed.pages.map((i) => i + 1) : parsed.error;
  };

  it('reads pages and ranges, as a print dialog does', () => {
    expect(pages('8')).toEqual([8]);
    expect(pages('3-5, 71-75')).toEqual([3, 4, 5, 71, 72, 73, 74, 75]);
    expect(pages('1-5, 8, 11-13')).toEqual([1, 2, 3, 4, 5, 8, 11, 12, 13]);
  });

  it('runs an open range to the last page, or from the first', () => {
    expect(pages('97-')).toEqual([97, 98, 99, 100]);
    expect(pages('-3')).toEqual([1, 2, 3]);
  });

  it('returns each page once, in document order', () => {
    expect(pages('9, 2-4, 3, 1')).toEqual([1, 2, 3, 4, 9]);
  });

  it('forgives what people type by accident', () => {
    expect(pages('  2 ,, 5 - 6 , ')).toEqual([2, 5, 6]);
    expect(pages('6-4')).toEqual([4, 5, 6]);
    expect(pages('3\u20135, 7\u20148')).toEqual([3, 4, 5, 7, 8]); // en and em dashes from autocorrect
  });

  it('says what is wrong in plain words', () => {
    expect(pages('')).toBe('Type at least one page number.');
    expect(pages(' , ')).toBe('Type at least one page number.');
    for (const text of ['a', '1 2', '-', '1-2-3', '2.5', '1;3']) {
      expect(pages(text)).toBe('Use only page numbers, commas and hyphens.');
    }
    expect(pages('0')).toBe('Page numbers start at 1.');
    expect(pages('7', 6)).toBe('This file has 6 pages. Type numbers from 1 to 6.');
    expect(pages('2', 1)).toBe('This file has only 1 page.');
    expect(pages('90-120')).toBe('This file has 100 pages. Type numbers from 1 to 100.');
    // Grouped as the visitor's locale writes numbers (1,200 or 1.200).
    expect(pages('5000-', 1200)).toBe(
      `This file has ${(1200).toLocaleString()} pages. Type numbers from 1 to ${(1200).toLocaleString()}.`,
    );
  });

  it('checks a huge number before counting pages up to it', () => {
    expect(pages('1-99999999999999999999')).toBe('This file has 100 pages. Type numbers from 1 to 100.');
  });
});

describe('formatPageRanges', () => {
  it('writes pages the way parsePageRanges reads them', () => {
    expect(formatPageRanges([])).toBe('');
    expect(formatPageRanges([1, 49, 98])).toBe('2, 50, 99');
    expect(formatPageRanges([0, 1, 2, 7, 10, 11])).toBe('1-3, 8, 11-12');
    for (const count of [1, 3, 4, 6, 312]) {
      const picked = defaultSamplePages(count);
      expect(parsePageRanges(formatPageRanges(picked), count)).toEqual({ pages: picked });
    }
  });
});

describe('estimateTryMs', () => {
  it('shares the pages between workers', () => {
    expect(estimateTryMs(1, 7)).toBe(5000);
    expect(estimateTryMs(8, 7)).toBe(10_000);
    expect(estimateTryMs(8, 1)).toBe(40_000);
    expect(estimateTryMs(3, 0)).toBe(15_000); // never divides by zero
  });
});

describe('askForPages', () => {
  const ask = (count: number, tried: number[], filled: number[]) => {
    const zero = (pages: number[]) => pages.map((page) => page - 1);
    const { heading, before, example, after } = askForPages(count, new Set(zero(tried)), zero(filled));
    return [heading, before + example + after];
  };

  it('asks for the first pages, then for others', () => {
    expect(ask(6, [], [2, 4, 5])).toEqual([
      'Which pages do you want to try first?',
      'A quick check before you convert. Keep the pages below, or type your own, like 1-3, 6.',
    ]);
    expect(ask(6, [4, 2, 5], [1, 3, 6])).toEqual([
      'Which pages do you want to try next?',
      "You've tried pages 2, 4-5. Keep the pages below, or type your own, like 1-3, 6.",
    ]);
  });

  it('says when one page or none is left', () => {
    expect(ask(6, [1, 2, 3, 4, 5], [6])).toEqual([
      'One page left to try',
      "You've tried pages 1-5. Keep the page below, or type your own, like 1-3, 6.",
    ]);
    expect(ask(6, [1, 2, 3, 4, 5, 6], [1, 2, 3, 6])).toEqual([
      "You've tried every page",
      'Try some again, like 2-4, 6, or convert the whole file.',
    ]);
  });

  it('gives an example that fits the file and differs from the field', () => {
    for (let count = 2; count <= 8; count++) {
      const filled = defaultSamplePages(count);
      const { example } = askForPages(count, new Set(), filled);
      const parsed = parsePageRanges(example, count);
      expect('pages' in parsed && parsed.pages).toBeTruthy();
      expect(example).not.toBe(formatPageRanges(filled));
    }
    expect(ask(1, [], [1])).toEqual(['Try this page first', 'A quick check before you convert.']);
  });
});
