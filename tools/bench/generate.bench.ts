// Generates corpus v1 once: `pnpm bench:generate`. Writes the PDFs to .cache/bench/corpus-v1/,
// the ground truth to tools/bench/truth/ and the manifest (with SHA-256s) to tools/bench/.
// Corpus categories are immutable once published; to add new ones without touching the rest:
//   BENCH_ONLY=french,german pnpm bench:generate
// which generates only those and merges them into the existing manifest.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { CATEGORIES, PAGES_PER_CATEGORY, PR_PAGES_PER_CATEGORY } from '../../apps/web/bench/categories';
import { corpusDir, corpusVersion, manifestPath, truthDir } from './paths';

interface Generated {
  id: string;
  pdfBase64: string;
  truth: string[];
  meta: { skew: number; rotate: number; turned?: number }[];
}

test('generate corpus', async ({ page, browser }) => {
  mkdirSync(corpusDir, { recursive: true });
  mkdirSync(truthDir, { recursive: true });
  await page.goto('/bench/generate.html');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('DOM.enable');
  await devtools.send('CSS.enable');
  const only = process.env.BENCH_ONLY?.split(',').filter(Boolean);
  const previous = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as { categories: { id: string }[] }).categories
    : [];
  const generated: Record<string, unknown>[] = [];
  for (const category of CATEGORIES.filter((c) => !only || only.includes(c.id))) {
    // Every character must be drawn in the bench's own fonts: one missing from a font would be drawn in
    // a system font, and the corpus would depend on the machine that made it (ADR 51).
    const ids = (await page.evaluate(
      (id) => window.bench.textForFontCheck?.(id as never),
      category.id,
    )) as string[];
    const { root } = await devtools.send('DOM.getDocument');
    for (const id of ids) {
      const { nodeId } = await devtools.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `#${id}`,
      });
      const { fonts } = await devtools.send('CSS.getPlatformFontsForNode', { nodeId });
      const system = fonts
        .filter((f) => !f.isCustomFont)
        .map((f) => `${f.familyName} (${f.glyphCount} glyphs)`);
      expect(system, `${category.id}: text in ${id} drawn with system fonts`).toEqual([]);
    }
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
      Array.from({ length: Math.min(PR_PAGES_PER_CATEGORY, out.truth.length) }, (_, i) => i),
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
    generated.push({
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
  // Keep every previously published category; replace or append the ones generated now.
  const byId = new Map(previous.map((c) => [c.id, c as Record<string, unknown>]));
  for (const c of generated) byId.set(c.id as string, c);
  const order = [...CATEGORIES.map((c) => c.id), ...previous.map((c) => c.id)];
  const categories = [...byId.values()].sort(
    (a, b) => order.indexOf(a.id as string) - order.indexOf(b.id as string),
  );
  writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        version: corpusVersion,
        generatedWith: { browser: `chromium ${browser.version()}` },
        pagesPerCategory: PAGES_PER_CATEGORY,
        prPagesPerCategory: PR_PAGES_PER_CATEGORY,
        textSources: 'tools/bench/text/paragraphs*.json (Project Gutenberg and Wikisource, public domain)',
        fonts: 'tools/bench/fonts (Noto fonts, SIL OFL 1.1)',
        categories,
      },
      null,
      2,
    )}\n`,
  );
});
