// Generates corpus v1 once: `pnpm bench:generate`. Writes the PDFs to .cache/bench/corpus-v1/,
// the ground truth to tools/bench/truth/ and the manifest (with SHA-256s) to tools/bench/.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { CATEGORIES, PAGES_PER_CATEGORY, PR_PAGES_PER_CATEGORY } from '../../apps/web/bench/categories';
import { corpusDir, corpusVersion, manifestPath, truthDir } from './paths';

interface Generated {
  id: string;
  pdfBase64: string;
  truth: string[];
  meta: { skew: number; rotate: number }[];
}

test('generate corpus', async ({ page, browser }) => {
  mkdirSync(corpusDir, { recursive: true });
  mkdirSync(truthDir, { recursive: true });
  await page.goto('/bench/generate.html');
  const categories = [];
  for (const category of CATEGORIES) {
    const out = (await page.evaluate((id) => window.bench.generate?.(id as never), category.id)) as Generated;
    const pdf = Buffer.from(out.pdfBase64, 'base64');
    const file = `${category.id}.pdf`;
    writeFileSync(join(corpusDir, file), pdf);
    // Quick set for pull requests: the first pages of each category, as their own small file.
    const full = await PDFDocument.load(pdf);
    const quick = await PDFDocument.create();
    quick.setProducer(full.getProducer() ?? '');
    quick.setCreationDate(new Date(Date.UTC(2026, 0, 1)));
    quick.setModificationDate(new Date(Date.UTC(2026, 0, 1)));
    for (const copied of await quick.copyPages(
      full,
      Array.from({ length: PR_PAGES_PER_CATEGORY }, (_, i) => i),
    )) {
      quick.addPage(copied);
    }
    const prPdf = Buffer.from(await quick.save());
    const prFile = `${category.id}.pr.pdf`;
    writeFileSync(join(corpusDir, prFile), prPdf);
    writeFileSync(
      join(truthDir, `${category.id}.json`),
      `${JSON.stringify({ category: category.id, pages: out.truth, meta: out.meta }, null, 2)}\n`,
    );
    categories.push({
      ...category,
      file,
      bytes: pdf.length,
      sha256: createHash('sha256').update(pdf).digest('hex'),
      prFile,
      prBytes: prPdf.length,
      prSha256: createHash('sha256').update(prPdf).digest('hex'),
    });
    console.log(category.id, `${(pdf.length / 1e6).toFixed(1)} MB`);
  }
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        version: corpusVersion,
        generatedWith: { browser: `chromium ${browser.version()}` },
        pagesPerCategory: PAGES_PER_CATEGORY,
        prPagesPerCategory: PR_PAGES_PER_CATEGORY,
        textSources: 'tools/bench/text/paragraphs.json (Project Gutenberg, public domain)',
        fonts: 'tools/bench/fonts (Noto Serif / Noto Sans, SIL OFL 1.1)',
        categories,
      },
      null,
      2,
    )}\n`,
  );
});
