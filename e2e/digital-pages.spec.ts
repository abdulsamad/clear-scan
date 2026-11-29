import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { addDigitalPage, convert, makeScannedPdf } from './fixtures';

const STANDARD_FONTS = `${dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))}/standard_fonts/`;
const DIGITAL = [
  'Quarterly summary prepared directly in a word processor.',
  'Zygomorphic widgets were shipped to every regional office.',
];

async function pageTexts(pdf: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS });
  const doc = await task.promise;
  const texts: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    texts.push(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' '),
    );
  }
  await task.destroy();
  return texts;
}

async function run(page: Page, input: Uint8Array) {
  await page.setInputFiles('#file', {
    name: 'mixed.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  return pageTexts(new Uint8Array(await readFile(await download.path())));
}

const occurrences = (text: string, word: string) => text.split(word).length - 1;

test('pages that already have real text are kept as is', async ({ page }) => {
  await page.goto('/');
  const scanned = await makeScannedPdf(page, [{ lines: ['The quick brown fox jumps over the lazy dog.'] }]);
  const input = await addDigitalPage(scanned, DIGITAL);
  const [scan, digital] = await run(page, input);
  expect(scan).toContain('quick brown fox');
  expect(occurrences(digital ?? '', 'Zygomorphic')).toBe(1); // not duplicated by an OCR layer
  await expect(page.locator('.job-detail')).toContainText('1 page already had real text, kept as is');
});

test('"re-read pages that already have text" OCRs them too', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Re-read pages that already have real text').check();
  const scanned = await makeScannedPdf(page, [{ lines: ['The quick brown fox jumps over the lazy dog.'] }]);
  const input = await addDigitalPage(scanned, DIGITAL);
  const [, digital] = await run(page, input);
  expect(occurrences(digital ?? '', 'Zygomorphic')).toBe(2); // original text + OCR layer
  await expect(page.locator('.job-detail')).not.toContainText('kept as is');
  // The choice is remembered.
  await page.reload();
  await expect(page.getByLabel('Re-read pages that already have real text')).toBeChecked();
});
