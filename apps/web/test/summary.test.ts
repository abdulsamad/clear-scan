import { describe, expect, it } from 'vitest';
import { pageList } from '../src/format';
import { chartBars, LOW_CONFIDENCE, sizeChange, summarize } from '../src/summary';

const page = (
  text: string,
  confidence: number | null,
  ocr = true,
  skew = 0,
  failed = false,
  rotation = 0,
) => ({
  text,
  confidence,
  ocr,
  skew,
  rotation: rotation as 0 | 90 | 180 | 270,
  failed,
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

  it('splits pages into read, blank, kept and failed', () => {
    expect(summary).toMatchObject({ pages: 5, read: 2, blank: 1, kept: 1, failed: 1, restored: 1 });
    expect(summary.series.map((p) => p.kind)).toEqual(['read', 'low', 'blank', 'kept', 'failed']);
    expect(summary.lowPages).toEqual([2]);
    expect(summary.failedPages).toEqual([5]);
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
        { page: 1, kind: 'low', confidence: 40, skew: 0, rotation: 0 },
        { page: 2, kind: 'failed', confidence: null, skew: 0, rotation: 0 },
        { page: 3, kind: 'read', confidence: 90, skew: 0, rotation: 0 },
      ],
      1,
    );
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ kind: 'failed', confidence: 65 });
    expect(bars[0]?.counts).toEqual({ read: 1, low: 1, blank: 0, kept: 0, failed: 1 });
  });

  it('marks kept and blank groups without a confidence', () => {
    const bars = chartBars([
      { page: 1, kind: 'kept', confidence: null, skew: 0, rotation: 0 },
      { page: 2, kind: 'blank', confidence: null, skew: 0, rotation: 0 },
    ]);
    expect(bars.map((b) => [b.kind, b.confidence])).toEqual([
      ['kept', null],
      ['blank', null],
    ]);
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
