// The published figures (ADR 80): what counts as a change, and that everything written is up to date.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FullResults } from '../../apps/web/vite/figures';
import { compare, findChanges, parseResults } from './changes';
import { brokenClaims, CLAIMS } from './claims';
import { publishedPath, repoRoot } from './paths';
import { publishedFiles, readmeText } from './report';

const json = readFileSync(publishedPath, 'utf8');
const published = parseResults(json);
const changed = (edit: (r: FullResults) => void) => {
  const r = JSON.parse(json) as FullResults;
  edit(r);
  return r;
};
const category = (r: FullResults, id: string) => {
  const found = r.categories[id];
  if (!found) throw new Error(id);
  return found;
};
const text = (file: string) => readFileSync(join(repoRoot, file), 'utf8');

describe('what is published', () => {
  it('matches the results: run `pnpm bench:report` if not', async () => {
    for (const [file, expected] of Object.entries(await publishedFiles(published)))
      expect(text(file), file).toBe(expected);
  });
  it('has every part of README that is filled in', () => {
    expect(() => readmeText('no parts', published)).toThrow(/summary/);
    expect(() => readmeText('<!-- bench:typo --><!-- /bench -->', published)).toThrow(/typo/);
  });
});

describe('sentences that depend on the results', () => {
  const plain = (s: string) => s.replace(/\s+/g, ' ');
  it.each(CLAIMS)('$file still says "$text"', ({ file, text: claim }) => {
    expect(plain(text(file))).toContain(claim);
  });
  it('are all true', () => {
    expect(brokenClaims(published).map((c) => `${c.file}: ${c.text}`)).toEqual([]);
  });
  it('are found when a figure makes them false', () => {
    const worse = changed((r) => {
      category(r, 'scan-200').ocr.cer = 0.08;
      category(r, 'historical-1827').reference.cer = 3;
    });
    expect(brokenClaims(worse).map((c) => c.text)).toEqual([
      expect.stringContaining('4 characters in 10,000'),
      expect.stringContaining('too close to call'),
    ]);
  });
});

describe('compare', () => {
  it('unchanged: not for the date, speed, versions or a figure nobody publishes', () => {
    const same = changed((r) => {
      r.date = '2027-02-07';
      r.browser = 'chromium 999.0';
      r.referenceTesseract = 'tesseract 9.9.9';
      category(r, 'clean').pagesPerMinute = 1;
      category(r, 'clean').reference.wer = 99;
    });
    expect(compare(published, same)).toMatchObject({ changes: [], regressions: [] });
  });

  it('changed: lists old and new figures and the versions, with no warning', () => {
    const after = changed((r) => {
      category(r, 'clean').ocr.cer = 0.01;
      r.referenceTesseract = 'tesseract 9.9.9';
    });
    const { changes, regressions, markdown } = compare(published, after);
    const before = `${category(published, 'clean').ocr.cer.toFixed(2)}%`;
    expect(changes).toEqual([{ id: 'clean', figure: 'OCR CER', before, after: '0.01%' }]);
    expect(regressions).toEqual([]);
    expect(markdown).toContain(`| clean | OCR CER | ${before} | 0.01% |`);
    expect(markdown).toContain(`| ${published.referenceTesseract} | tesseract 9.9.9 |`);
    expect(markdown).not.toContain('WARNING');
  });

  it('regression: warns first, and still lists the figures', () => {
    const after = changed((r) => {
      category(r, 'letters').ocr.cer = 20;
    });
    const { regressions, markdown } = compare(published, after);
    expect(regressions).toHaveLength(1);
    expect(markdown).toMatch(/^> \[!WARNING\]\n> \*\*Regression\.\*\*/);
    expect(markdown).toContain('| letters | OCR CER |');
  });

  it('lists a category that is new or gone', () => {
    const fewer = changed((r) => {
      delete r.categories.clean;
    });
    expect(findChanges(published, fewer)).toContainEqual(
      expect.objectContaining({ id: 'clean', figure: 'OCR CER', after: '-' }),
    );
    expect(findChanges(fewer, published)).toContainEqual(
      expect.objectContaining({ id: 'clean', figure: 'OCR CER', before: '-' }),
    );
  });
});

describe('parseResults', () => {
  it.each<[string, (r: FullResults) => void]>([
    ['the quick set', (r) => (r.set = 'pr')],
    ['a Mac', (r) => (r.platform = 'darwin')],
    ['a missing total', (r) => delete (r as Partial<FullResults>).real],
    ['a rate that is not a number', (r) => (category(r, 'clean').ocr.cer = '0<b>' as never)],
    ['markup in a version', (r) => (r.referenceTesseract = 'tesseract <script>')],
    ['markup in a description', (r) => (category(r, 'clean').description = '[x](https://x.test)|')],
    ['pages that do not add up', (r) => (r.overall.ocr.pages = 1)],
  ])('refuses results with %s', (_what, edit) => {
    expect(() => parseResults(JSON.stringify(changed(edit)))).toThrow(/Not publishable/);
  });
});
