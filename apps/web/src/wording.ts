// Wording for two small features, as pure text with no DOM so it can be tested: the hint that the
// document's language may be wrong, and the rows of "Unfinished from earlier" (ADR 47).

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
