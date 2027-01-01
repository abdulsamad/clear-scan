// The published accuracy figures (ADR 80), all from the last accepted full benchmark run on Linux,
// tools/bench/baseline-full-linux.json. `%BENCH_...%` placeholders put them in the pages here and in
// README.md (tools/bench/report.ts), so no figure is typed by hand.

import type { Plugin } from 'vite';
import results from '../../../tools/bench/baseline-full-linux.json' with { type: 'json' };

export interface Rates {
  /** Characters wrong, in percent. */
  cer: number;
  /** Words wrong, in percent; null for text without spaces between words (Chinese). */
  wer: number | null;
  pages: number;
}

export interface Scores {
  ocr: Rates;
  /** The text copied out of the finished PDF. */
  layer: Rates;
  /** The `tesseract` command with its default settings, and with its local threshold. */
  reference: Rates;
  referenceLocal: Rates;
}

export interface FullResults {
  set: string;
  platform: string;
  corpusVersion: number;
  browser: string;
  tesseractCore: string;
  model: string;
  referenceTesseract: string;
  date: string;
  categories: Record<string, Scores & { description: string; pagesPerMinute: number }>;
  overall: Scores;
  /** The categories that are real scans, together. */
  real: Scores;
}

/** Two digits are all "about one in ..." can claim. */
const oneIn = (cer: number) => Number((100 / cer).toPrecision(2)).toLocaleString('en-US');

/**
 * Every placeholder and its text. For each category, `ALL` and `REAL`: `_CER`, `_TESSERACT_CER` and
 * `_LOCAL_CER` (`0.70%`), the same with `_ROUND` (`1%`), `_ONE_IN` and `_PAGES`.
 */
export function figureValues(r: FullResults): Record<string, string> {
  const values: Record<string, string> = {
    SIMULATED_PAGES: String(r.overall.ocr.pages - r.real.ocr.pages),
    DATE: r.date,
    TESSERACT_VERSION: r.referenceTesseract.replace(/^tesseract /, ''),
  };
  for (const [id, scores] of Object.entries({ ...r.categories, all: r.overall, real: r.real })) {
    const key = id.toUpperCase().replaceAll('-', '_');
    for (const [name, rates] of [
      ['CER', scores.ocr],
      ['TESSERACT_CER', scores.reference],
      ['LOCAL_CER', scores.referenceLocal],
    ] as const) {
      values[`${key}_${name}`] = `${rates.cer.toFixed(2)}%`;
      values[`${key}_${name}_ROUND`] = `${Math.round(rates.cer)}%`;
    }
    values[`${key}_PAGES`] = String(scores.ocr.pages);
    if (scores.ocr.cer > 0) values[`${key}_ONE_IN`] = oneIn(scores.ocr.cer);
  }
  return values;
}

/** `text` with its `%BENCH_...%` placeholders filled. One the results don't have throws. */
export function fillFigures(text: string, values: Record<string, string>): string {
  return text.replace(/%BENCH_(\w*)%/g, (placeholder, key: string) => {
    const value = Object.hasOwn(values, key) ? values[key] : undefined;
    if (value === undefined) throw new Error(`${placeholder}: the benchmark results have no such figure`);
    return value;
  });
}

export function figuresPlugin(): Plugin {
  const values = figureValues(results);
  return { name: 'clearscan-figures', transformIndexHtml: (html) => fillFigures(html, values) };
}
