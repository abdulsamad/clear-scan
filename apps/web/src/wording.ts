// Wording for small features, as pure text with no DOM so it can be tested: the hint that the
// document's language may be wrong, the rows of "Unfinished from earlier" (ADR 47), and the find box
// and the doubtful words of the comparison (ADR 49, 68).

import { plural } from './format';

/** "English", "English and French", "English, French and German": names as a sentence lists them. */
export function nameList(names: readonly string[], joiner: 'and' | 'or' = 'and'): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} ${joiner} ${names.at(-1)}`;
}

/**
 * What to say when most pages read with low confidence (`languageMayBeWrong`, summary.ts). `names` are
 * the languages the pages were read with; "or", because the text may be in any other one. `next` is
 * what to do again: convert a finished file, or try a few pages again.
 */
export function languageHintText(names: readonly string[], next: 'convert' | 'try' = 'convert'): string {
  return `Most pages read with low confidence. If the text isn't in ${nameList(names, 'or')}, change the language and ${next} again.`;
}

/** "Convert all" and " 6 pages": apart, as a phone's comparison has room for the first only. */
export function convertLabel(pages: number): [action: string, pages: string] {
  return [pages === 1 ? 'Convert' : 'Convert all', ` ${plural(pages, 'page')}`];
}

/** The setting's label, as the page shows it. */
const FORCE_LABEL = 'Re-read pages that already have real text';

/** What a row needs of a saved job (a subset of core's `UnfinishedJob`). */
export interface UnfinishedRow {
  name?: string | undefined;
  pagesSaved: number;
  pages?: number | undefined;
  languages?: readonly string[] | undefined;
  force?: boolean | undefined;
}

/** "340 of 1,200 pages read", "all 1,200 pages read", or "340 pages read" when the total isn't known. */
export function pagesReadText({ pagesSaved, pages }: UnfinishedRow): string {
  if (!pages || pagesSaved > pages) return `${plural(pagesSaved, 'page')} read`;
  if (pagesSaved === pages) return `all ${plural(pages, 'page')} read`;
  return `${pagesSaved.toLocaleString()} of ${plural(pages, 'page')} read`;
}

/**
 * One row: "report.pdf - 340 of 1,200 pages read", and what to change to continue when it was read
 * with other settings than the ones chosen now: " - read in French; switch to French to continue", or
 * ' - turn on "Re-read pages that already have real text" to continue'. Saved pages belong to the
 * languages (in the order chosen) and that setting they were read with: both are part of the job's key,
 * so the same file under others starts over.
 */
export function unfinishedText(
  row: UnfinishedRow,
  current: readonly string[],
  languageName: (code: string) => string,
  force: boolean,
): string {
  let text = `${row.name || 'A file'} - ${pagesReadText(row)}`;
  const steps: string[] = [];
  const saved = row.languages;
  if (saved?.length && saved.join() !== current.join()) {
    const names = nameList(saved.map(languageName));
    text += ` - read in ${names};`;
    steps.push(`switch to ${names}`);
  }
  if (row.force !== undefined && row.force !== force) {
    if (!steps.length) text += ' -';
    steps.push(`turn ${row.force ? 'on' : 'off'} "${FORCE_LABEL}"`);
  }
  if (steps.length) text += ` ${steps.join(' and ')} to continue`;
  return text;
}

/**
 * A side's matches on the page shown, beside its caption: "3 matches", "No matches", or "No text" for
 * a side with no text to search (`null`), which is not the same as finding nothing in it.
 */
export function matchCountText(count: number | null): string {
  if (count === null) return 'No text';
  if (count === 0) return 'No matches';
  return `${count.toLocaleString()} ${count === 1 ? 'match' : 'matches'}`;
}

/** Where a search of the comparison's pages stands. */
export interface FindState {
  /** What the comparison's pages are: a converted file's, or the pages tried before converting. */
  unit: 'page' | 'tried page';
  /** How many pages the comparison has, and of those, how many have been searched so far. */
  total: number;
  searched: number;
  /** How many of the searched pages have a match, on either side. */
  withMatch: number;
  /** The page shown is the n-th of those (from 1), or null when it has none. */
  position: number | null;
}

/**
 * The find box's status: "Searching... 40 of 300 pages" while pages are being read, then "2 of 5 pages
 * with a match" on a page that has one, "5 pages with a match" on one that doesn't, or "No pages with a
 * match". After a try, "tried pages": the rest of the file wasn't searched. `brief`, for a phone's narrow
 * box: "Searching 13%", "2 of 5 pages", "No matches".
 */
export function findStatusText(state: FindState, brief = false): string {
  const { unit, total, searched, withMatch, position } = state;
  if (brief) {
    if (searched < total) return `Searching ${Math.floor((100 * searched) / total)}%`;
    if (!withMatch) return 'No matches';
    const pages = plural(withMatch, 'page');
    return position === null ? pages : `${position.toLocaleString()} of ${pages}`;
  }
  if (searched < total) return `Searching... ${searched.toLocaleString()} of ${plural(total, unit)}`;
  if (!withMatch) return `No ${unit}s with a match`;
  const pages = `${plural(withMatch, unit)} with a match`;
  return position === null ? pages : `${position.toLocaleString()} of ${pages}`;
}

/**
 * What the find box says to screen readers once typing pauses: the page, each side's matches (left out
 * while not known yet) and the status, as in "Page 4: original no text, searchable 2 matches. 2 of 3
 * pages with a match." While pages are still being read the status is only "Searching", so the count
 * going up isn't read out page by page.
 */
export function findAnnouncement(
  page: string,
  original: string | null,
  result: string | null,
  state: FindState,
): string {
  const sides = [
    original && `original ${original.toLowerCase()}`,
    result && `searchable ${result.toLowerCase()}`,
  ]
    .filter(Boolean)
    .join(', ');
  const status = state.searched < state.total ? 'Searching' : findStatusText(state);
  return `${page}${sides ? `: ${sides}` : ''}. ${status}.`;
}

/** How many doubtful words the comparison has (ADR 68): "12", or "3 of 12" at the one with index `at`. */
export function doubtText(at: number | null, total: number): string {
  return at === null ? total.toLocaleString() : `${(at + 1).toLocaleString()} of ${total.toLocaleString()}`;
}

/** Scripts written with no space between words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
/** Whether `run` is a word, and not only marks: specks on a scan are often read as a dash or a dot. */
export const isWord = (run: string): boolean => /[\p{L}\p{N}]/u.test(run);

/** Words in `text`: what spaces separate ("2:08" and "a.m." are one each), but for scripts without them. */
export function countWords(text: string): number {
  let count = 0;
  for (const run of text.split(/\s+/)) {
    if (!isWord(run)) continue;
    if (!segmenter || !UNSPACED.test(run)) count++;
    else for (const { isWordLike } of segmenter.segment(run)) if (isWordLike) count++;
  }
  return count;
}

/** How many of a page's words are doubtful: "6%". */
export function doubtShare(count: number, doubtful: number): string {
  return `${Math.min(100, Math.round((doubtful / Math.max(1, count)) * 100)) || '<1'}%`;
}

/** What the comparison says of the page shown: "384 words on this page, 23 doubtful (6%)". */
export function pageStatsText(count: number, doubtful: number): string {
  const unsure = doubtful ? `, ${doubtful.toLocaleString()} doubtful (${doubtShare(count, doubtful)})` : '';
  return `${plural(count, 'word')} on this page${unsure}`;
}
