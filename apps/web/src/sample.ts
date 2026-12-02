// Which pages to try OCR on before converting a whole file: typed as page ranges, as in a browser's
// print dialog ("1-5, 8, 11-13"), with no limit on how many (ADR 36).

/**
 * Pages filled in by default (0-based, ascending): three spread through the file - the second page
 * (the first is often a cover or blank), the middle and the second-to-last. Short files: all pages,
 * or pages 2-4 of four.
 */
export function defaultSamplePages(count: number): number[] {
  if (count <= 3) return Array.from({ length: Math.max(0, count) }, (_, i) => i);
  if (count === 4) return [1, 2, 3];
  return [...new Set([1, Math.floor(count / 2), count - 2])].sort((a, b) => a - b);
}

const EXAMPLE = '1-5, 8, 11-13';

/**
 * Read page ranges as a print dialog does: page numbers and ranges separated by commas. `71-` runs
 * to the last page and `-5` from the first. Also taken: a range written backwards, an en or em dash
 * (typed by autocorrect), and stray commas or spaces. Returns the pages 0-based, ascending, each
 * once; or why the text can't be read, in words for the person typing it.
 */
export function parsePageRanges(text: string, pageCount: number): { pages: number[] } | { error: string } {
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return { error: `Enter the pages to try, like ${EXAMPLE}.` };
  const pages = new Set<number>();
  for (const part of parts) {
    const match = /^(\d+)?\s*(?:([-\u2013\u2014])\s*(\d+)?)?$/.exec(part);
    if (!match || (!match[1] && !match[3])) return { error: `Use page numbers and ranges, like ${EXAMPLE}.` };
    const [, first, dash, last] = match;
    let from = first ? Number(first) : 1;
    let to = last ? Number(last) : dash ? pageCount : from;
    if (from > to) [from, to] = [to, from];
    if (from < 1) return { error: 'Pages start at 1.' };
    if (to > pageCount)
      return {
        error: `This file has ${pageCount === 1 ? '1 page' : `${pageCount.toLocaleString()} pages`}.`,
      };
    for (let page = from; page <= to; page++) pages.add(page - 1);
  }
  return { pages: [...pages].sort((a, b) => a - b) };
}

/** Pages (0-based, ascending) written the way parsePageRanges reads them: "2, 50, 99", "1-3, 8". */
export function formatPageRanges(pages: readonly number[]): string {
  const ranges: string[] = [];
  for (let i = 0; i < pages.length;) {
    let j = i;
    while (j + 1 < pages.length && (pages[j + 1] as number) === (pages[j] as number) + 1) j++;
    const from = (pages[i] as number) + 1;
    const to = (pages[j] as number) + 1;
    ranges.push(from === to ? String(from) : `${from}-${to}`);
    i = j + 1;
  }
  return ranges.join(', ');
}

/**
 * Each worker reads a page in about 5 seconds: the README's ~0.7 s per page on an 8-core machine
 * comes from 7 workers. Rough by nature - dense or tilted pages take longer, pages that already
 * have text almost no time - so it is only ever shown as "about".
 */
const PAGE_MS_PER_WORKER = 5000;

/** About how long trying `pages` pages takes with `workers` workers, in milliseconds. */
export const estimateTryMs = (pages: number, workers: number): number =>
  Math.ceil(pages / Math.max(1, workers)) * PAGE_MS_PER_WORKER;
