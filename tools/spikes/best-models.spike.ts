// Does tessdata_best read better than the tessdata_fast models we ship? A measurement only: the app is
// unchanged. The real pipeline runs, and only the model bytes (and their pinned SHA-256) are swapped, in
// the test browser's network. Models are read from .cache/tessdata_best/<commit>/.
//   BEST_CATEGORIES=urdu,arabic BEST_REPEATS=2 pnpm exec playwright test -c tools/spikes --project=chromium best-models.spike
//   node tools/spikes/best-models.report.ts
// BEST_SET=full reads every page of a category instead of its first four.
//
// Some best models carry Tesseract settings of their own (Arabic, Chinese). `best` runs with our fast
// model's settings, so that only the network differs; `stock` is the best file untouched.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import fast from '../../packages/core/src/langs/manifest.json' with { type: 'json' };
import { corpusDir, manifestPath, repoRoot } from '../bench/paths';
import best from './best-models.json' with { type: 'json' };
import { CONFIG, parts, withSettingsOf } from './best-models.data';

type Model = 'fast' | 'best' | 'stock';
const SET = process.env.BEST_SET === 'full' ? 'full' : 'pr';
const REPEATS = Number(process.env.BEST_REPEATS ?? 1);
const CATEGORIES = (process.env.BEST_CATEGORIES ?? '').split(',').filter(Boolean);
const outDir = join(repoRoot, '.cache/best-models', SET);

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const corpus = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  categories: {
    id: string;
    language?: string;
    file: string;
    sha256: string;
    prFile: string;
    prSha256: string;
  }[];
};

const fastFile = (code: string) =>
  readFileSync(join(repoRoot, '.cache/tessdata', fast.commit, `${code}.traineddata`));
const bestFile = (code: string) =>
  readFileSync(join(repoRoot, '.cache/tessdata_best', best.commit, `${code}.traineddata`));
const languageOf = (id: string) => corpus.categories.find((c) => c.id === id)?.language ?? 'eng';

async function runOnce(id: string, model: Model, repeat: number, baseURL: string) {
  const category = corpus.categories.find((c) => c.id === id);
  if (!category) throw new Error(`unknown category ${id}`);
  const code = category.language ?? 'eng';
  const pdf = join(corpusDir, SET === 'pr' ? category.prFile : category.file);
  expect(sha256(readFileSync(pdf)), pdf).toBe(SET === 'pr' ? category.prSha256 : category.sha256);

  // A new browser each time: nothing cached, and its peak memory is this run's alone.
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL });
    const problems: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text().slice(0, 300));
    });
    page.on('pageerror', (e) => problems.push(String(e).slice(0, 300)));

    let served = 0;
    if (model !== 'fast') {
      const fastHash = (fast.models as Record<string, { sha256: string }>)[code]?.sha256 as string;
      expect(sha256(fastFile(code)), `${code} fast model`).toBe(fastHash);
      const file = bestFile(code);
      expect(sha256(file), `${code} best model`).toBe((best.models as Record<string, string>)[code]);
      const data = model === 'stock' ? file : withSettingsOf(file, fastFile(code));
      const bestHash = sha256(data);
      // The pipeline still checks the hash: it now accepts the best model and would reject the fast one.
      await page.route(/langs\/manifest\.json/, async (route) => {
        const response = await route.fetch();
        const text = await response.text();
        expect(text).toContain(fastHash);
        await route.fulfill({ response, body: text.replace(fastHash, bestHash) });
      });
      await page.route(`**/${code}.traineddata.gz`, async (route) => {
        served++;
        await route.fulfill({ body: data, contentType: 'application/octet-stream' });
      });
    }

    await page.goto('/bench/run.html');
    await page.setInputFiles('#file', pdf);
    const load = loadavg()[0];
    const out = await page.evaluate(
      async ({ pipeline, language }) => {
        const { ocrPdf } = await import(pipeline);
        const appAssets = '/src/assets.ts';
        const { assets, createCanvas } = await import(appAssets);
        const file = (document.getElementById('file') as HTMLInputElement).files?.[0] as File;
        const finished: number[] = [];
        const result = await ocrPdf(new Uint8Array(await file.arrayBuffer()), {
          // The benchmark's pinned core build.
          assets: {
            ...assets,
            tesseract: {
              ...assets.tesseract,
              coreUrl: `${assets.tesseract.coreUrl}tesseract-core-simd-lstm.wasm.js`,
            },
          },
          createCanvas,
          languages: [language],
          resume: false,
          // One page at a time, so that a page's time is its own.
          workers: 1,
          onProgress: ({ stage }: { stage: string }) => {
            if (stage === 'recognizing') finished.push(performance.now());
          },
        });
        return {
          texts: result.pages.map((p: { text: string }) => p.text) as string[],
          confidence: result.pages.map((p: { confidence: number | null }) => p.confidence) as number[],
          failures: result.failures.map((f: { error: unknown }) => String(f.error)) as string[],
          seconds: finished.slice(1).map((t, i) => (t - (finished[i] as number)) / 1000),
        };
      },
      { pipeline: `/@fs${repoRoot}/packages/core/src/pipeline.ts`, language: code },
    );
    expect(out.failures).toEqual([]);
    expect(out.seconds.length).toBe(out.texts.length);
    if (model !== 'fast') expect(served, 'best model served').toBeGreaterThan(0);

    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    // The kernel's own high-water mark of the tab's process, OCR worker included.
    const peaks = processInfo
      .filter((p) => p.type === 'renderer')
      .map((p) => Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${p.id}/status`, 'utf8'))?.[1] ?? 0));

    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, `${id}-${model}-${repeat}.json`),
      `${JSON.stringify(
        {
          id,
          code,
          model,
          repeat,
          browser: browser.version(),
          load,
          peakMb: Math.max(...peaks) / 1024,
          problems,
          ...out,
        },
        null,
        2,
      )}\n`,
    );
    const mean = out.seconds.reduce((a, b) => a + b, 0) / out.seconds.length;
    console.log(`${id} ${model} #${repeat}: ${mean.toFixed(2)} s/page, ${problems.length} problems`);
  } finally {
    await browser.close();
  }
}

test.skip(!CATEGORIES.length, 'set BEST_CATEGORIES');
for (const id of CATEGORIES)
  test(`best-models ${id}`, async ({ baseURL }) => {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      // fast, best, best, fast: a slow drift of the machine's speed falls on both.
      const order: Model[] = ['fast', 'best'];
      if (parts(bestFile(languageOf(id))).found.has(CONFIG)) order.push('stock');
      if (repeat % 2 === 0) order.reverse();
      for (const model of order) await runOnce(id, model, repeat, baseURL as string);
    }
  });
