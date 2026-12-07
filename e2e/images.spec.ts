// Photos and scans saved as images (ADR 50): images added together become one searchable PDF, a page
// each in the order of their names, every page the image's own pixels turned the right way up.

import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { convert, makeTextImage, withOrientation } from './fixtures';

const STANDARD_FONTS = `${dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))}/standard_fonts/`;

/** Each page's size in points and its text, as a PDF viewer would see them. */
async function readPages(pdf: Uint8Array) {
  const task = getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS });
  const doc = await task.promise;
  const pages: { width: number; height: number; text: string }[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const [, , width = 0, height = 0] = page.view;
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ');
    pages.push({ width, height, text });
  }
  await task.destroy();
  return pages;
}

test('images added together become one searchable PDF, in name order and the right way up', async ({
  page,
}) => {
  await page.goto('/');
  const first = ['Photographed page one', 'Receipt Number 1123581321'];
  const second = ['Sideways phone photo two', 'Order Number 3455891442'];
  const third = ['Screenshot page three', 'Ticket Number 2337761098'];
  // Stored on its side, as a phone held upright stores it: EXIF says to turn it a quarter clockwise.
  const plain = await makeTextImage(page, second, 'image/jpeg', 'sideways');
  const sideways = withOrientation(plain, 6);
  // Added out of order: the names put them in order (page-2 before page-10).
  await page.setInputFiles('#file', [
    {
      name: 'page-10.png',
      mimeType: 'image/png',
      buffer: Buffer.from(await makeTextImage(page, third, 'image/png')),
    },
    { name: 'page-2.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(sideways) },
    {
      name: 'page-1.webp',
      mimeType: 'image/webp',
      buffer: Buffer.from(await makeTextImage(page, first, 'image/webp')),
    },
  ]);

  const card = page.locator('.job');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.job-name')).toHaveText('page-1.webp and 2 more images');
  await expect(page.locator('#added-note')).toHaveText('Added 3 files. 3 images make one PDF.');
  await expect(card.locator('.job-status')).toHaveText('Ready - one PDF of 3 images', { timeout: 30_000 });
  await expect(card.locator('.convert')).toHaveText('Convert all 3 pages');

  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 3 pages', { timeout: 120_000 });
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('page-1-ocr.pdf');
  const output = new Uint8Array(await readFile(await file.path()));

  const pages = await readPages(output);
  expect(pages).toHaveLength(3);
  expect(pages[0]?.text).toContain('Photographed page one');
  expect(pages[1]?.text).toContain('Sideways phone photo two');
  expect(pages[1]?.text).toContain('3455891442');
  expect(pages[2]?.text).toContain('Screenshot page three');
  // Each image is 1700 x 2200 pixels upright and records no resolution: a 300 dpi page, 408 x 528
  // points. The sideways JPEG is portrait too, turned by its EXIF orientation.
  for (const { width, height } of pages) {
    expect(Math.round(width)).toBe(408);
    expect(Math.round(height)).toBe(528);
  }

  // The JPEG is in the PDF as it was added, byte for byte, but for its EXIF: not decoded or compressed
  // again, and without what EXIF says about the photo.
  const doc = await PDFDocument.load(output);
  const jpegs = doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream && object.dict.get(PDFName.of('Filter'))?.toString() === '/DCTDecode',
    );
  expect(jpegs.map((stream) => Buffer.from(stream.getContents()).equals(Buffer.from(plain)))).toContain(true);
});

test('says which files are neither PDFs nor images', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file', [
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    { name: 'photo.heic', mimeType: 'image/heic', buffer: Buffer.from('not decoded here') },
  ]);
  await expect(page.locator('.job.error')).toHaveCount(2);
  await expect(page.locator('.job.error').first()).toContainText('Not a PDF or an image (JPG, PNG or WebP).');
  // An image all the same: it says which images are read, and what to do with this one.
  await expect(page.locator('.job.error').nth(1)).toContainText(
    'Only JPG, PNG and WebP images can be read. Save this one as JPG or PNG and add that.',
  );
  await expect(page.locator('#added-note')).toHaveText("Added 2 files. 2 can't be read.");
});

test('an image that cannot be read says so on its card', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file', {
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('not an image'),
  });
  await expect(page.locator('.job.error')).toContainText("broken.png can't be read", { timeout: 30_000 });
});
