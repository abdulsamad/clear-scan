// What a full run would change in the published figures (ADR 80). `node tools/bench/changes.ts [file]`
// writes it to the summary page of the GitHub run, or prints it.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResults, Rates, Scores } from '../../apps/web/vite/figures.ts';
import { brokenClaims } from './claims.ts';
import { publishedPath, resultsDir } from './paths.ts';
import { findRegressions, TOLERANCE } from './score.ts';

const KINDS = { ocr: 'OCR', layer: 'Copy-paste', reference: 'Tesseract', referenceLocal: 'Tesseract, local' };
const TEXTS = ['browser', 'tesseractCore', 'model', 'referenceTesseract', 'date'] as const;
/** Nothing that could be markup: these end up in Markdown and on the site. */
const PLAIN = /^[\w .,:;@()/%&'+-]+$/;

/** Full Linux results from a file, checked: it may be a download, and only these may be published. */
export function parseResults(json: string): FullResults {
  const r = JSON.parse(json) as FullResults;
  const check = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`Not publishable benchmark results: ${what}`);
  };
  check(r.set === 'full', 'not the full set');
  check(r.platform === 'linux', 'not from Linux');
  for (const key of TEXTS) check(typeof r[key] === 'string' && PLAIN.test(r[key]), key);
  check(/^\d{4}-\d\d-\d\d$/.test(r.date), 'date');

  const rate = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const checkScores = (id: string, scores: Scores | undefined) => {
    for (const kind of Object.keys(KINDS) as (keyof Scores)[]) {
      const rates = scores?.[kind];
      check(rate(rates?.cer) && (rates?.wer === null || rate(rates?.wer)), `${id} ${kind}`);
      check(Number.isInteger(rates?.pages) && rates?.pages === scores?.ocr.pages, `${id} ${kind} pages`);
    }
  };
  const categories = Object.entries(r.categories ?? {});
  check(categories.length > 0, 'no categories');
  for (const [id, category] of categories) {
    check(/^[a-z0-9-]+$/.test(id), `category ${id}`);
    check(PLAIN.test(category.description), `${id} description`);
    checkScores(id, category);
  }
  checkScores('overall', r.overall);
  checkScores('real', r.real);
  check(r.overall.ocr.pages === categories.reduce((sum, [, c]) => sum + c.ocr.pages, 0), 'overall pages');
  return r;
}

export interface Change {
  id: string;
  figure: string;
  before: string;
  after: string;
}

/** Every published figure that differs. Not the date, speed or versions: alone they change no figure. */
export function findChanges(before: FullResults, after: FullResults): Change[] {
  const rows = (r: FullResults): Record<string, Scores> => ({
    ...r.categories,
    'All pages': r.overall,
    'Real scans': r.real,
  });
  const old = rows(before);
  const now = rows(after);
  const pct = (n: number | null | undefined) => (n === undefined || n === null ? '-' : `${n.toFixed(2)}%`);
  const figures = (scores: Scores | undefined): Record<string, string> => ({
    Pages: String(scores?.ocr.pages ?? '-'),
    ...Object.fromEntries(
      Object.entries(KINDS).map(([kind, label]) => {
        const rates: Rates | undefined = scores?.[kind as keyof Scores];
        return [`${label} CER`, pct(rates?.cer)];
      }),
    ),
    'OCR WER': pct(scores?.ocr.wer),
  });
  return [...new Set([...Object.keys(old), ...Object.keys(now)])].flatMap((id) => {
    const was = figures(old[id]);
    return Object.entries(figures(now[id]))
      .filter(([figure, value]) => was[figure] !== value)
      .map(([figure, value]) => ({ id, figure, before: was[figure] ?? '-', after: value }));
  });
}

export interface Comparison {
  changes: Change[];
  regressions: string[];
  /** The pull request's description, and the run's summary. */
  markdown: string;
}

export function compare(before: FullResults, after: FullResults): Comparison {
  const changes = findChanges(before, after);
  const regressions = findRegressions(before.categories, after.categories, TOLERANCE);
  if (!changes.length) return { changes, regressions, markdown: 'No published accuracy figure changed.\n' };
  const claims = brokenClaims(after);
  const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');
  const parts = [
    regressions.length
      ? `> [!WARNING]\n> **Regression.** The benchmark's gate failed: these error rates rose by more than ${TOLERANCE} points.\n> Merging accepts them as the new baseline.\n\n${list(regressions)}`
      : '',
    claims.length
      ? `**Sentences to rewrite**, no longer true with these figures (\`tools/bench/claims.ts\`):\n\n${list(claims.map((c) => `\`${c.file}\`: "${c.text}"`))}`
      : '',
    `| Pages | Figure | Published | New |\n|---|---|---|---|\n${changes
      .map((c) => `| ${c.id} | ${c.figure} | ${c.before} | ${c.after} |`)
      .join('\n')}`,
    `| | Published | New |\n|---|---|---|\n${(
      [
        ['Tesseract command', 'referenceTesseract'],
        ['Browser', 'browser'],
        ['OCR engine', 'tesseractCore'],
        ['Model', 'model'],
        ['Run', 'date'],
      ] as const
    )
      .map(([label, key]) => `| ${label} | ${before[key]} | ${after[key]} |`)
      .join('\n')}`,
  ];
  return { changes, regressions, markdown: `${parts.filter(Boolean).join('\n\n')}\n` };
}

if (import.meta.main) {
  const file = process.argv[2] ?? join(resultsDir, 'full-latest.json');
  let text = '## Published figures\n\n';
  if (existsSync(file)) {
    const published = parseResults(readFileSync(publishedPath, 'utf8'));
    const { changes, markdown } = compare(published, parseResults(readFileSync(file, 'utf8')));
    text += markdown;
    if (changes.length && process.env.GITHUB_REF === 'refs/heads/main')
      text += '\nTo publish these, run `pnpm bench:update` on your computer.\n';
  } else text += 'The benchmark stopped before it had scores.\n';
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  else console.log(text);
}
