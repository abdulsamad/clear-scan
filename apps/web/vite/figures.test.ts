import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { figureValues, fillFigures, type FullResults } from './figures';
import { PAGES, pageFile } from './pages';

const root = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const results = JSON.parse(read('tools/bench/baseline-full-linux.json')) as FullResults;
const values = figureValues(results);

describe('figureValues', () => {
  const rates = (cer: number, pages = 12) => ({ cer, wer: null, pages });
  const scores = (cer: number, pages?: number) => ({
    ocr: rates(cer, pages),
    layer: rates(cer, pages),
    reference: rates(cer * 2, pages),
    referenceLocal: rates(cer * 1.5, pages),
  });
  const made = figureValues({
    ...results,
    date: '2027-02-07',
    referenceTesseract: 'tesseract 5.6.0',
    categories: { 'scan-200': { ...scores(0.3), description: 'x', pagesPerMinute: 1 } },
    overall: scores(0.5, 50),
    real: scores(6.18, 45),
  });

  it('writes rates as they are published, exact and rounded', () => {
    expect(made).toMatchObject({
      SCAN_200_CER: '0.30%',
      SCAN_200_TESSERACT_CER: '0.60%',
      SCAN_200_ONE_IN: '330',
      REAL_CER: '6.18%',
      REAL_CER_ROUND: '6%',
      REAL_TESSERACT_CER_ROUND: '12%',
    });
  });
  it('counts the pages and names the run', () => {
    expect(made).toMatchObject({
      ALL_PAGES: '50',
      REAL_PAGES: '45',
      SIMULATED_PAGES: '5',
      DATE: '2027-02-07',
      TESSERACT_VERSION: '5.6.0',
    });
  });
});

describe('fillFigures', () => {
  it('fills every placeholder', () => {
    expect(fillFigures('<td>%BENCH_A%</td> %BRAND_NAME% 100%', { A: '1%' })).toBe(
      '<td>1%</td> %BRAND_NAME% 100%',
    );
  });
  it.each(['%BENCH_TYPO_CER%', '%BENCH_%', '%BENCH_scan%', '%BENCH_constructor%'])('fails for %s', (text) => {
    expect(() => fillFigures(text, { A: '1%' })).toThrow(text);
  });
  it.each(PAGES)('knows every figure on %s', (path) => {
    expect(fillFigures(read(`apps/web/${pageFile(path)}`), values)).not.toContain('%BENCH_');
  });
});
