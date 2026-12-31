// Makes the sample behind "Try a sample" (ADR 63): six pages of the benchmark's 1827 book scan ("The
// Mummy", Volume 1, public domain, from Wikimedia Commons). They have no text layer, so one gets an old,
// poor one: what Tesseract reads from a small copy of the page, mistakes and all.
//   gh release download bench-corpus-v1 --pattern historical-1827.pdf --dir .cache/bench/corpus-v1
//   node scripts/sample-pdf.ts      (after a build, which downloads the English model)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream, type PDFPage } from 'pdf-lib';
import { corpusDir, repoRoot } from '../tools/bench/paths.ts';

/** Pages 6, 66, 86, 166, 206 and 246 of the book, by their place in the benchmark's file. */
const PAGES = [1, 6, 2, 10, 11, 13];
/** Which of them has the old text layer, and how wide the copy it was read from is, in pixels. */
const OLD_TEXT = { page: 1, width: 320 };

const fromCore = createRequire(join(repoRoot, 'packages/core/package.json'));
const { createWorker } = fromCore(
  'tesseract.js',
) as typeof import('../packages/core/node_modules/tesseract.js');

/** The page's scan: its one image, a JPEG. */
function scanOf(page: PDFPage): Buffer {
  const images = page.node.Resources()?.lookup(PDFName.of('XObject')) as import('pdf-lib').PDFDict;
  const image = images.lookup(images.keys()[0]!);
  if (!(image instanceof PDFRawStream)) throw new Error('The page has no scan');
  return Buffer.from(image.contents);
}

async function shrink(jpeg: Buffer, width: number): Promise<Buffer> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const url = await page.evaluate(
      async ([src, w]) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = Math.round((w * image.height) / image.width);
        const context = canvas.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      },
      [`data:image/jpeg;base64,${jpeg.toString('base64')}`, width] as const,
    );
    return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  } finally {
    await browser.close();
  }
}

/** A one-page PDF of only the invisible text read from `image`. */
async function readBadly(image: Buffer): Promise<Uint8Array> {
  const { commit } = JSON.parse(
    readFileSync(join(repoRoot, 'packages/core/src/langs/manifest.json'), 'utf8'),
  ) as { commit: string };
  const model = join(repoRoot, `apps/web/public/lib/tessdata_fast@${commit.slice(0, 12)}/eng.traineddata.gz`);
  const langPath = mkdtempSync(join(tmpdir(), 'sample-pdf-'));
  try {
    writeFileSync(join(langPath, 'eng.traineddata'), gunzipSync(readFileSync(model)));
    const worker = await createWorker('eng', 1, { langPath, gzip: false, cacheMethod: 'none' });
    const { data } = await worker.recognize(image, { pdfTextOnly: true }, { text: true, pdf: true });
    await worker.terminate();
    console.log(`The old text layer:\n${data.text}`);
    return Uint8Array.from(data.pdf!);
  } finally {
    rmSync(langPath, { recursive: true });
  }
}

const book = await PDFDocument.load(readFileSync(join(corpusDir, 'historical-1827.pdf')));
const sample = await PDFDocument.create({ updateMetadata: false }); // no dates: the same file every time
sample.setTitle('The Mummy, Volume 1 (1827): six scanned pages');
for (const page of await sample.copyPages(book, PAGES)) sample.addPage(page);

const page = sample.getPage(OLD_TEXT.page);
const [layer] = await sample.embedPdf(await readBadly(await shrink(scanOf(page), OLD_TEXT.width)));
page.drawPage(layer!, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });

const bytes = await sample.save();
writeFileSync(join(repoRoot, 'apps/web/public/sample-book-1827.pdf'), bytes);
console.log(`sample-book-1827.pdf: ${PAGES.length} pages, ${(bytes.length / 1e6).toFixed(2)} MB`);
