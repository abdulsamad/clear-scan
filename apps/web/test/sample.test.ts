import { describe, expect, it } from 'vitest';
import { defaultSamplePages, estimateTryMs, formatPageRanges, parsePageRanges } from '../src/sample';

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
    expect(pages('')).toBe('Enter the pages to try, like 1-5, 8, 11-13.');
    expect(pages(' , ')).toBe('Enter the pages to try, like 1-5, 8, 11-13.');
    for (const text of ['a', '1 2', '-', '1-2-3', '2.5', '1;3']) {
      expect(pages(text)).toBe('Use page numbers and ranges, like 1-5, 8, 11-13.');
    }
    expect(pages('0')).toBe('Pages start at 1.');
    expect(pages('7', 6)).toBe('This file has 6 pages.');
    expect(pages('2', 1)).toBe('This file has 1 page.');
    expect(pages('90-120')).toBe('This file has 100 pages.');
    // Grouped as the visitor's locale writes numbers (1,200 or 1.200).
    expect(pages('5000-', 1200)).toBe(`This file has ${(1200).toLocaleString()} pages.`);
  });

  it('checks a huge number before counting pages up to it', () => {
    expect(pages('1-99999999999999999999')).toBe('This file has 100 pages.');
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
