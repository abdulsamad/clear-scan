import { describe, expect, it } from 'vitest';
import { defaultSamplePages, MAX_SAMPLE_PAGES } from '../src/sample';

describe('defaultSamplePages', () => {
  it('ticks every page of a short file', () => {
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

  it('never ticks more than the limit', () => {
    for (let count = 0; count < 50; count++) {
      expect(defaultSamplePages(count).length).toBeLessThanOrEqual(MAX_SAMPLE_PAGES);
    }
  });
});
