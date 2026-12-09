// Accuracy benchmark runner.
//   pnpm bench               quick set (first pages of each category) - the pull-request gate
//   pnpm bench:full          all pages, plus the native Tesseract reference column
// Env: BENCH_SET=pr|full, BENCH_REFERENCE=1 (needs `tesseract` on PATH),
//      BENCH_UPDATE_BASELINE=1 to accept the current scores as the new baseline.
// Baselines are per operating system (baseline-<set>-<platform>.json): the browser draws page images
// slightly differently on each (ADR 3), which moves CER by more than the gate's tolerance.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import modelManifest from '../../packages/core/src/langs/manifest.json' with { type: 'json' };
import { corpusDir, manifestPath, repoRoot, resultsDir, truthDir } from './paths';
import { aggregate, findRegressions, type PageScore, type Rates, scorePage } from './score';

const SET = process.env.BENCH_SET === 'full' ? 'full' : 'pr';
const REFERENCE = process.env.BENCH_REFERENCE === '1';
const UPDATE_BASELINE = process.env.BENCH_UPDATE_BASELINE === '1';
/** A category fails the gate if its error rate rises by more than this many percentage points. */
const TOLERANCE = 0.1;

interface ManifestCategory {
  id: string;
  /** Tesseract language of the text; absent means English. */
  language?: string;
  /** Written without spaces between words: no word error rate. */
  unspaced?: boolean;
  description: string;
  file: string;
  sha256: string;
  prFile: string;
  prSha256: string;
}
interface CategoryResult {
  description: string;
  ocr: Rates;
  layer: Rates;
  reference?: Rates;
  pagesPerMinute: number;
}
interface Results {
  set: string;
  platform: NodeJS.Platform;
  corpusVersion: number;
  browser: string;
  tesseractCore: string;
  model: string;
  referenceTesseract?: string;
  date: string;
  categories: Record<string, CategoryResult>;
  overall: { ocr: Rates; layer: Rates; reference?: Rates };
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  version: number;
  categories: ManifestCategory[];
};
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function referenceText(png: Buffer, dpi: number, work: string, language: string): string {
  const image = join(work, 'page.png');
  writeFileSync(image, png);
  const tessdata = join(repoRoot, '.cache/tessdata', modelManifest.commit);
  return execFileSync(
    'tesseract',
    [image, 'stdout', '--tessdata-dir', tessdata, '-l', language, '--oem', '1', '--dpi', String(dpi)],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 },
  );
}

async function runCategory(page: Page, category: ManifestCategory, truth: string[], work: string) {
  const file = join(corpusDir, SET === 'pr' ? category.prFile : category.file);
  await page.goto('/bench/run.html');
  await page.setInputFiles('#file', file);
  const out = (await page.evaluate(
    (lang) => window.bench.run?.(lang as never),
    category.language ?? 'eng',
  )) as {
    seconds: number;
    ocr: string[];
    layer: string[];
  };
  expect(out.ocr.length, `${category.id}: page count`).toBe(truth.length);

  const ocr: PageScore[] = [];
  const layer: PageScore[] = [];
  const reference: PageScore[] = [];
  const language = category.language ?? 'eng';
  const words = !category.unspaced;
  for (const [i, reference_] of truth.entries()) {
    ocr.push(scorePage(out.ocr[i] ?? '', reference_, words));
    layer.push(scorePage(out.layer[i] ?? '', reference_, words));
    if (REFERENCE) {
      const rendered = (await page.evaluate((n) => window.bench.renderForReference?.(n as never), i + 1)) as {
        pngBase64: string;
        dpi: number;
      };
      reference.push(
        scorePage(
          referenceText(Buffer.from(rendered.pngBase64, 'base64'), rendered.dpi, work, language),
          reference_,
          words,
        ),
      );
    }
  }
  return {
    scores: { ocr, layer, reference },
    result: {
      description: category.description,
      ocr: aggregate(ocr),
      layer: aggregate(layer),
      ...(REFERENCE ? { reference: aggregate(reference) } : {}),
      pagesPerMinute: Math.round((truth.length / out.seconds) * 60),
    } satisfies CategoryResult,
  };
}

test(`accuracy benchmark (${SET} set)`, async ({ page, browser }) => {
  for (const c of manifest.categories) {
    const file = join(corpusDir, SET === 'pr' ? c.prFile : c.file);
    expect(existsSync(file), `missing ${file} - run \`pnpm bench:fetch\``).toBe(true);
    expect(sha256(file), `${file} does not match corpus-v${manifest.version}.json`).toBe(
      SET === 'pr' ? c.prSha256 : c.sha256,
    );
  }
  const work = mkdtempSync(join(tmpdir(), 'clearscan-bench-'));
  const all = { ocr: [] as PageScore[], layer: [] as PageScore[], reference: [] as PageScore[] };
  const categories: Record<string, CategoryResult> = {};
  for (const category of manifest.categories) {
    const truthFile = JSON.parse(readFileSync(join(truthDir, `${category.id}.json`), 'utf8')) as {
      pages: string[];
    };
    const truth = SET === 'pr' ? truthFile.pages.slice(0, 4) : truthFile.pages;
    const { scores, result } = await runCategory(page, category, truth, work);
    categories[category.id] = result;
    all.ocr.push(...scores.ocr);
    all.layer.push(...scores.layer);
    all.reference.push(...scores.reference);
    console.log(
      `${category.id.padEnd(12)} OCR CER ${result.ocr.cer}%  text-layer CER ${result.layer.cer}%` +
        (result.reference ? `  native ${result.reference.cer}%` : ''),
    );
  }

  const results: Results = {
    set: SET,
    platform: process.platform,
    corpusVersion: manifest.version,
    browser: `chromium ${browser.version()}`,
    tesseractCore: 'tesseract.js-core simd-lstm',
    model: `tessdata_fast eng @ ${modelManifest.commit.slice(0, 12)}`,
    ...(REFERENCE
      ? { referenceTesseract: execFileSync('tesseract', ['--version'], { encoding: 'utf8' }).split('\n')[0] }
      : {}),
    date: new Date().toISOString().slice(0, 10),
    categories,
    overall: {
      ocr: aggregate(all.ocr),
      layer: aggregate(all.layer),
      ...(REFERENCE ? { reference: aggregate(all.reference) } : {}),
    },
  };
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, `${SET}-latest.json`), `${JSON.stringify(results, null, 2)}\n`);

  // Regression gate against the committed baseline for this operating system.
  const baselinePath = join(import.meta.dirname, `baseline-${SET}-${process.platform}.json`);
  // In CI a missing baseline is an error, not a free pass: refresh it as BENCHMARK.md describes.
  expect(
    UPDATE_BASELINE || !process.env.CI || existsSync(baselinePath),
    `missing ${baselinePath} (see "Regression gate" in BENCHMARK.md)`,
  ).toBe(true);
  if (UPDATE_BASELINE || !existsSync(baselinePath)) {
    writeFileSync(baselinePath, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`Baseline written: ${baselinePath}`);
    return;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Results;
  const regressions = findRegressions(baseline.categories, categories, TOLERANCE);
  expect(regressions, 'accuracy regressions (update the baseline only if intended)').toEqual([]);
});
