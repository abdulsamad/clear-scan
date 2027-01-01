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

/**
 * Pages to fill in for another try (0-based, ascending): up to three not in `tried`, each from the middle
 * of the longest stretch not tried yet. None once every page has been.
 */
export function nextSamplePages(count: number, tried: ReadonlySet<number>): number[] {
  const taken = new Set(tried);
  const next: number[] = [];
  while (next.length < 3) {
    let longest = 0;
    let middle = 0;
    for (let page = 0, from = 0; page <= count; page++) {
      if (page < count && !taken.has(page)) continue;
      if (page - from > longest) {
        longest = page - from;
        middle = from + ((longest - 1) >> 1);
      }
      from = page + 1;
    }
    if (!longest) break;
    taken.add(middle);
    next.push(middle);
  }
  return next.sort((a, b) => a - b);
}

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
  if (!parts.length) return { error: 'Type at least one page number.' };
  const pages = new Set<number>();
  for (const part of parts) {
    const match = /^(\d+)?\s*(?:([-\u2013\u2014])\s*(\d+)?)?$/.exec(part);
    if (!match || (!match[1] && !match[3])) return { error: 'Use only page numbers, commas and hyphens.' };
    const [, first, dash, last] = match;
    let from = first ? Number(first) : 1;
    let to = last ? Number(last) : dash ? pageCount : from;
    if (from > to) [from, to] = [to, from];
    if (from < 1) return { error: 'Page numbers start at 1.' };
    if (to > pageCount) {
      const last = pageCount.toLocaleString();
      return {
        error:
          pageCount === 1
            ? 'This file has only 1 page.'
            : `This file has ${last} pages. Type numbers from 1 to ${last}.`,
      };
    }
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

/** "Tried pages 2, 4-5", or only how many when the list would be long. */
export function triedText(pages: readonly number[]): string {
  const ranges = formatPageRanges(pages);
  if (ranges.length > 24) return `Tried ${pages.length.toLocaleString()} pages`;
  return `Tried ${pages.length === 1 ? 'page' : 'pages'} ${ranges}`;
}

/** Shown as an example: the first that fits the file and isn't what the field already holds. */
const EXAMPLES = ['1-3, 6', '2-4, 6', '1-2, 4', '1, 3-4', '1-2', '1'];

export interface PagesQuestion {
  heading: string;
  /** The line under it, around the example. */
  before: string;
  example: string;
  after: string;
}

/** How the card asks for pages to try, with `tried` tried so far and `filled` in the field (all 0-based). */
export function askForPages(
  count: number,
  tried: ReadonlySet<number>,
  filled: readonly number[],
): PagesQuestion {
  const field = formatPageRanges(filled);
  const example = EXAMPLES.find((text) => text !== field && !('error' in parsePageRanges(text, count))) ?? '';
  const left = count - tried.size;
  if (!left) {
    const [before, after] = ['Try some again, like ', ', or convert the whole file.'];
    return { heading: "You've tried every page", before, example, after };
  }
  const sofar = tried.size
    ? `You've ${triedText([...tried].sort((a, b) => a - b)).replace('Tried', 'tried')}.`
    : 'A quick check before you convert.';
  if (!example) return { heading: 'Try this page first', before: sofar, example, after: '' };
  return {
    heading: !tried.size
      ? 'Which pages do you want to try first?'
      : left === 1
        ? 'One page left to try'
        : 'Which pages do you want to try next?',
    before: `${sofar} Keep the ${filled.length === 1 ? 'page' : 'pages'} below, or type your own, like `,
    example,
    after: '.',
  };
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
