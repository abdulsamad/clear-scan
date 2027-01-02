import { describe, expect, it } from 'vitest';
import { pageList, pageListParts } from '../src/format';
import {
  barLook,
  barPage,
  chartBars,
  chartLegend,
  chartTitle,
  checkPlan,
  firstBar,
  LOW_CONFIDENCE,
  languageMayBeWrong,
  pageExcerpt,
  type PagePoint,
  pagesFrom,
  sizeChange,
  summarize,
} from '../src/summary';

const page = (
  text: string,
  confidence: number | null,
  ocr = true,
  skew = 0,
  failed = false,
  rotation = 0,
  unreadInk = false,
) => ({
  text,
  confidence,
  ocr,
  skew,
  rotation: rotation as 0 | 90 | 180 | 270,
  failed,
  unreadInk,
  doubtful: [],
});

const result = {
  pdf: new Uint8Array(800),
  restoredPages: 1,
  pages: [
    page('The quick brown fox', 92, true, 0, false, 180), // upside down, read turned (ADR 7)
    page('jumps over', LOW_CONFIDENCE - 1, true, -2.5), // tilted, read straightened
    page('', 30), // OCR'd, nothing found
    page('Born digital text', null, false),
    page('', null, false, 0, true), // couldn't be read, kept as it was (ADR 28)
  ],
};

describe('summarize', () => {
  const summary = summarize(result, {
    inputBytes: 1000,
    elapsedMs: 9000,
    workMs: 6000,
    languages: ['English'],
  });

  it('keeps the numbers of the pages tried, if these are only some of the file (ADR 72)', () => {
    expect(summary.numbers).toBeNull();
    const context = { inputBytes: 0, elapsedMs: 0, workMs: 0, languages: [] };
    expect(summarize(result, { ...context, numbers: [2, 4, 5, 8, 9] }).numbers).toEqual([2, 4, 5, 8, 9]);
  });

  it('splits pages into read, blank, kept and failed', () => {
    expect(summary).toMatchObject({ pages: 5, read: 2, blank: 1, kept: 1, failed: 1, restored: 1 });
    expect(summary.series.map((p) => p.kind)).toEqual(['read', 'low', 'blank', 'kept', 'failed']);
    expect(summary.lowPages).toEqual([2]);
    expect(summary.failedPages).toEqual([5]);
    expect(summary.unreadPages).toEqual([]);
  });

  it('leaves out marks that are no words, which are not counted as words either', () => {
    const at = { confidence: 20, x: 0, y: 0, width: 0.1, height: 0.1 };
    const doubtful = ['teh', '-', '|', '7'].map((text) => ({ ...at, text }));
    const { series } = summarize(
      {
        pdf: new Uint8Array(1),
        restoredPages: 0,
        pages: [{ ...page('teh - | 7', 90), doubtful }],
      },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
    expect(series[0]?.doubtful.map(({ text }) => text)).toEqual(['teh', '7']);
  });

  it('keeps the doubtful words of the pages read, for the comparison (ADR 68)', () => {
    const doubtful = [{ text: 'teh', confidence: 40, x: 0.1, y: 0.2, width: 0.1, height: 0.02 }];
    const marked = summarize(
      {
        pdf: new Uint8Array(1),
        restoredPages: 0,
        pages: [
          { ...page('teh fox', 90), doubtful },
          { ...page('', 0), doubtful },
        ],
      },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
    expect(marked.series.map((p) => p.doubtful)).toEqual([doubtful, []]);
  });

  it('lists blank pages that are not blank to look at, still counted as blank (ADR 57)', () => {
    const unread = summarize(
      {
        pdf: new Uint8Array(1),
        restoredPages: 0,
        pages: [page('Read', 90), page('', 0, true, 0, false, 0, true), page('', 0)],
      },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
    expect(unread).toMatchObject({ read: 1, blank: 2, unreadPages: [2] });
    expect(unread.series.map((p) => [p.kind, p.unreadInk])).toEqual([
      ['read', false],
      ['blank', true],
      ['blank', false],
    ]);
  });

  it("counts pages read from a straightened or turned copy, keeping each page's tilt and turn", () => {
    expect(summary.straightened).toBe(1);
    expect(summary.turned).toBe(1);
    expect(summary.series.map((p) => p.rotation)).toEqual([180, 0, 0, 0, 0]);
    expect(summary.series.map((p) => p.skew)).toEqual([0, -2.5, 0, 0, 0]);
  });

  it('averages confidence over pages read with text only', () => {
    expect(summary.averageConfidence).toBe((92 + LOW_CONFIDENCE - 1) / 2);
  });

  it('times only the pages processed in this run, without the engine download', () => {
    expect(summary.elapsedMs).toBe(9000);
    expect(summary.secondsPerPage).toBe(1.5); // 6 s of work over 4 pages (1 restored)
  });

  it('counts words and non-space characters of all pages', () => {
    expect(summary.words).toBe(9);
    expect(summary.characters).toBe('Thequickbrownfoxjumpsover'.length + 'Borndigitaltext'.length);
  });

  it("keeps each page's word count and first words, in page order", () => {
    expect(summary.texts).toEqual([
      { words: 4, excerpt: 'The quick brown fox' },
      { words: 2, excerpt: 'jumps over' },
      { words: 0, excerpt: '' },
      { words: 3, excerpt: 'Born digital text' },
      { words: 0, excerpt: '' },
    ]);
  });

  it('reports sizes before and after', () => {
    expect(summary).toMatchObject({ bytesBefore: 1000, bytesAfter: 800 });
  });

  it('has no average or per-page time when there is nothing to measure', () => {
    const kept = summarize(
      { pdf: new Uint8Array(1), restoredPages: 1, pages: [page('text', null, false)] },
      { inputBytes: 1, elapsedMs: 10, workMs: 10, languages: [] },
    );
    expect(kept.averageConfidence).toBeNull();
    expect(kept.secondsPerPage).toBeNull();
  });
});

describe('chartBars', () => {
  const series = Array.from({ length: 300 }, (_, i) => ({
    page: i + 1,
    kind: i === 10 ? ('low' as const) : ('read' as const),
    confidence: i === 10 ? 40 : 90,
    skew: i === 11 ? 1.5 : 0,
    rotation: 0,
    unreadInk: false,
    doubtful: [],
  }));

  it('draws one bar per page when they fit', () => {
    expect(chartBars(series.slice(0, 6))).toHaveLength(6);
  });

  it('groups neighbouring pages evenly beyond the limit, keeping low pages visible', () => {
    const bars = chartBars(series, 120);
    expect(bars).toHaveLength(100); // 3 pages per bar
    expect(bars[0]).toMatchObject({ from: 1, to: 3, kind: 'read', confidence: 90 });
    expect(bars[0]?.counts).toEqual({ read: 3, low: 0, blank: 0, kept: 0, failed: 0 });
    expect(bars[3]).toMatchObject({ from: 10, to: 12, kind: 'low' });
    expect(bars[3]?.counts).toEqual({ read: 2, low: 1, blank: 0, kept: 0, failed: 0 });
    expect(bars[3]?.confidence).toBeCloseTo((90 + 40 + 90) / 3);
    expect(bars.map((b) => b.tilted)).toEqual(bars.map((_, i) => (i === 3 ? 1 : 0)));
    expect(bars.at(-1)).toMatchObject({ from: 298, to: 300 });
  });

  it('shows a group with a page that could not be read as failed, above a low page', () => {
    const bars = chartBars(
      [
        { page: 1, kind: 'low', confidence: 40, skew: 0, rotation: 0, unreadInk: false, doubtful: [] },
        { page: 2, kind: 'failed', confidence: null, skew: 0, rotation: 0, unreadInk: false, doubtful: [] },
        { page: 3, kind: 'read', confidence: 90, skew: 0, rotation: 0, unreadInk: false, doubtful: [] },
      ],
      1,
    );
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ kind: 'failed', confidence: 65 });
    expect(bars[0]?.counts).toEqual({ read: 1, low: 1, blank: 0, kept: 0, failed: 1 });
  });

  it('marks kept and blank groups without a confidence', () => {
    const bars = chartBars([
      { page: 1, kind: 'kept', confidence: null, skew: 0, rotation: 0, unreadInk: false, doubtful: [] },
      { page: 2, kind: 'blank', confidence: null, skew: 0, rotation: 0, unreadInk: false, doubtful: [] },
    ]);
    expect(bars.map((b) => [b.kind, b.confidence])).toEqual([
      ['kept', null],
      ['blank', null],
    ]);
  });

  it('counts the blank pages of a group that are not blank to look at', () => {
    const blank = { kind: 'blank' as const, confidence: null, skew: 0, rotation: 0 };
    const bars = chartBars(
      [
        { page: 1, ...blank, unreadInk: true, doubtful: [] },
        { page: 2, ...blank, unreadInk: false, doubtful: [] },
      ],
      1,
    );
    expect(bars[0]).toMatchObject({ kind: 'blank', unread: 1 });
    expect(bars[0]?.counts.blank).toBe(2);
  });

  it('marks the share of a grouped bar worth checking, not the whole bar (ADR 59)', () => {
    const look = (...points: Partial<PagePoint>[]) => {
      const point = { confidence: null, skew: 0, rotation: 0, unreadInk: false, doubtful: [] };
      const group = points.map((p, i) => ({ ...point, kind: 'read' as const, ...p, page: i + 1 }));
      const [bar] = chartBars(group, 1);
      return bar && barLook(bar);
    };
    const read = { kind: 'read', confidence: 90 } as const;
    const low = { kind: 'low', confidence: 40 } as const;
    expect(look(read, read, read, low)).toEqual({ kind: 'read', worth: 0.25 });
    expect(look(read, low, { kind: 'failed' }, { kind: 'blank', unreadInk: true })).toEqual({
      kind: 'read',
      worth: 0.75,
    });
    expect(look(low, low)).toEqual({ kind: 'read', worth: 1 });
    expect(look({ kind: 'kept' }, { kind: 'failed' })).toEqual({ kind: 'kept', worth: 0.5 });
    expect(look({ kind: 'blank' }, { kind: 'blank' })).toEqual({ kind: 'blank', worth: 0 });
    expect(look({ kind: 'failed' }, { kind: 'failed' })).toEqual({ kind: 'failed', worth: 0 });
    expect(look(low)).toEqual({ kind: 'low', worth: 0 }); // one page is drawn as what it is
  });

  it('says in its title how many pages a bar stands for', () => {
    expect(chartTitle(chartBars(series, 300))).toBe('Confidence per page');
    expect(chartTitle(chartBars(series, 120))).toBe('Confidence, 3 pages per bar');
  });

  it('explains each colour once, also when the last bar is a single weak page', () => {
    const weak = (length: number, ...pages: number[]) =>
      series.slice(0, length).map((p) => {
        const low = pages.includes(p.page);
        return { ...p, kind: low ? ('low' as const) : ('read' as const), confidence: low ? 40 : 90 };
      });
    const kinds = (length: number, ...pages: number[]) =>
      chartLegend(chartBars(weak(length, ...pages))).map(({ kind }) => kind);
    expect(kinds(121, 10, 121)).toEqual(['read', 'low']); // 60 bars of two pages, then one of page 121
    expect(kinds(121, 121)).toEqual(['read', 'low']);
    expect(kinds(120, 10)).toEqual(['read', 'low']);
    expect(kinds(121)).toEqual([]);
    const [, share] = chartLegend(chartBars(weak(121, 10, 121)));
    expect(share?.label).toBe("Share of the bar's pages worth checking");
  });
});

describe('the page shown under the chart', () => {
  const series = Array.from({ length: 9 }, (_, i) => ({
    page: i + 1,
    kind: i === 4 ? ('low' as const) : ('read' as const),
    confidence: i === 4 ? 40 : 90,
    skew: 0,
    rotation: 0,
    unreadInk: false,
    doubtful: [],
  }));

  it('starts at the first page worth checking, else at the first page', () => {
    expect(firstBar(chartBars(series), series)).toBe(4);
    expect(firstBar(chartBars(series, 3), series)).toBe(1);
    const good = series.slice(0, 4);
    expect(firstBar(chartBars(good), good)).toBe(0);
    const unread = good.map((p) =>
      p.page === 3 ? { ...p, kind: 'blank' as const, confidence: null, unreadInk: true } : p,
    );
    expect(firstBar(chartBars(unread), unread)).toBe(2);
  });

  it('opens the page worth checking in a bar of several pages, else its first', () => {
    expect(chartBars(series, 3).map((bar) => barPage(bar, series))).toEqual([1, 5, 7]);
  });
});

describe('pageExcerpt', () => {
  it('puts a short text on one line', () => {
    expect(pageExcerpt('  Two\n\nlines ')).toBe('Two lines');
  });

  it('cuts a long text between words', () => {
    expect(pageExcerpt('one two three four', 12)).toBe('one two...');
  });

  it('cuts a text without spaces between characters, never inside one', () => {
    expect(pageExcerpt('\u{20000}\u{20001}\u{20002}', 2)).toBe('\u{20000}\u{20001}...');
  });
});

describe('sizeChange', () => {
  it('signs the change against the original', () => {
    expect(sizeChange(1000, 820)).toBe('-18%');
    expect(sizeChange(1000, 1040)).toBe('+4%');
    expect(sizeChange(1000, 1002)).toBe('same size');
  });
});

describe('pageList', () => {
  it('lists a few pages and counts the rest', () => {
    expect(pageList([3])).toBe('3');
    expect(pageList([3, 7, 12])).toBe('3, 7 and 12');
    expect(pageList([1, 2, 3, 4, 5, 6, 7])).toBe('1, 2, 3, 4, 5 and 2 more');
  });
});

describe('pageListParts', () => {
  it('gives the shown page numbers apart from the words between them', () => {
    expect(pageListParts([3])).toEqual([3]);
    expect(pageListParts([3, 7])).toEqual([3, ' and ', 7]);
    expect(pageListParts([3, 7, 12])).toEqual([3, ', ', 7, ' and ', 12]);
  });

  it('shortens a long list as pageList does: only the numbers shown are parts', () => {
    expect(pageListParts([1, 2, 3, 4, 5, 6, 7])).toEqual([
      1,
      ', ',
      2,
      ', ',
      3,
      ', ',
      4,
      ', ',
      5,
      ' and 2 more',
    ]);
    expect(pageListParts([1, 2, 3, 4, 5, 6], 2)).toEqual([1, ', ', 2, ' and 4 more']);
    expect(pageListParts([])).toEqual([]);
  });

  it('reads the same as pageList', () => {
    for (const pages of [[], [9], [4, 17], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6, 1234]]) {
      const text = pageListParts(pages)
        .map((part) => (typeof part === 'number' ? part.toLocaleString() : part))
        .join('');
      expect(text).toBe(pageList(pages));
    }
  });
});

describe('checkPlan', () => {
  /** One letter per page: r read, l low, f failed, b blank, u blank with unread ink, k kept. */
  const plan = (kinds: string) => {
    const series = [...kinds].map((kind, i) => ({ page: i + 1, kind }));
    const pagesOf = (kind: string) => series.filter((p) => p.kind === kind).map((p) => p.page);
    return checkPlan({
      pages: series.length,
      kept: pagesOf('k').length,
      lowPages: pagesOf('l'),
      failedPages: pagesOf('f'),
      unreadPages: pagesOf('u'),
    });
  };

  it('has no plan when every page already had real text: nothing was read', () => {
    expect(plan('kkk')).toBeNull();
  });

  it('steps through the pages worth checking, low and failed together in page order', () => {
    expect(plan('rlrrfrl')).toEqual({ pages: [2, 5, 7], label: 'Check 3 pages' });
  });

  it('says "1 page" for one', () => {
    expect(plan('rrlr')).toEqual({ pages: [3], label: 'Check 1 page' });
    expect(plan('rf')).toEqual({ pages: [2], label: 'Check 1 page' });
  });

  it('lists a page once even if it is in both lists', () => {
    const both = checkPlan({ pages: 3, kept: 0, lowPages: [2, 3], failedPages: [3], unreadPages: [] });
    expect(both?.pages).toEqual([2, 3]);
  });

  it('includes pages no text was found on though they are not blank, but not blank pages (ADR 57)', () => {
    expect(plan('rburl')).toEqual({ pages: [3, 5], label: 'Check 2 pages' });
    expect(plan('ub')).toEqual({ pages: [1], label: 'Check 1 page' });
  });

  it('offers the whole file when no page is worth checking, from page 1', () => {
    const all = plan('rrbr');
    expect(all?.label).toBe('Compare pages');
    expect(all?.pages).toEqual([1, 2, 3, 4]);
  });

  it('offers a file with some kept pages as long as one page was read', () => {
    expect(plan('krk')?.label).toBe('Compare pages');
    expect(plan('klk')?.pages).toEqual([2]);
  });

  it('agrees with what summarize reports', () => {
    const summary = summarize(result, { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] });
    expect(checkPlan(summary)).toEqual({ pages: [2, 5], label: 'Check 2 pages' });
  });
});

describe('pagesFrom', () => {
  it('steps through the plan from a page in it, else through the whole file (ADR 59)', () => {
    expect(pagesFrom({ pages: [2, 4] }, 4, 5)).toEqual([2, 4]);
    expect(pagesFrom({ pages: [2, 4] }, 3, 5)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('languageMayBeWrong', () => {
  const summaryOf = (pages: ReturnType<typeof page>[]) =>
    summarize(
      { pdf: new Uint8Array(1), restoredPages: 0, pages },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
  const good = page('Clear text', 90);
  const low = page('Garbled text', LOW_CONFIDENCE - 1);

  it('is false when no page was read with text', () => {
    expect(languageMayBeWrong(summaryOf([]))).toBe(false);
    expect(languageMayBeWrong(summaryOf([page('', 20), page('Real', null, false)]))).toBe(false);
  });

  it('is true when half of the pages read are low', () => {
    expect(languageMayBeWrong(summaryOf([good, low]))).toBe(true);
    expect(languageMayBeWrong(summaryOf([low]))).toBe(true);
  });

  it('is false when fewer than half are low', () => {
    expect(languageMayBeWrong(summaryOf([good, low, good]))).toBe(false);
  });

  it('counts a page at the confidence limit as read, not low', () => {
    const edge = page('Edge', LOW_CONFIDENCE);
    expect(languageMayBeWrong(summaryOf([edge, low, low]))).toBe(true);
    expect(languageMayBeWrong(summaryOf([edge, edge, low]))).toBe(false);
  });

  it('does not count kept, blank or failed pages either way', () => {
    const kept = page('Born digital', null, false);
    const blank = page('', 30);
    const failed = page('', null, false, 0, true);
    // The only page read with text is low.
    expect(languageMayBeWrong(summaryOf([kept, blank, failed, low]))).toBe(true);
    // The only page read with text is good, among many that say nothing.
    expect(languageMayBeWrong(summaryOf([kept, kept, blank, blank, failed, good]))).toBe(false);
    // Half low among the pages read, however many others there are.
    expect(languageMayBeWrong(summaryOf([kept, blank, failed, good, low]))).toBe(true);
  });
});
