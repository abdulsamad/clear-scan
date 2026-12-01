import { readFileSync } from 'node:fs';
// Before converting: a dropped file waits on a review card that shows its pages, a few pages can be
// tried (the sample is a real searchable PDF), and trying sends and saves nothing. After converting,
// the card shows a summary. ADR 0014.

import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { type FixturePage, makeScannedPdf, OLD_PAGE_TEXT } from './fixtures';

const STANDARD_FONTS = `${dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))}/standard_fonts/`;

const PAGES: FixturePage[] = [
  { lines: ['Cover page of the annual report.'] },
  { lines: ['The quick brown fox jumps over the lazy dog.'] },
  { lines: ['Pack my box with five dozen liquor jugs.'] },
  { lines: ['Sphinx of black quartz, judge my vow.'] },
  { lines: ['How vexingly quick daft zebras jump.'] },
  { lines: ['The five boxing wizards jump quickly.'] },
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
        .replace(/\s+/g, ' ')
        .trim(),
    );
  }
  await task.destroy();
  return texts;
}

/** Every request the page makes to the usage counter. */
function captureEvents(page: Page): string[] {
  const events: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/event') events.push(request.postData() ?? '');
  });
  return events;
}

const drop = (page: Page, name: string, pdf: Uint8Array) =>
  page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) });

test('tries a few pages before converting, then summarises the whole file', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await drop(page, 'report.pdf', await makeScannedPdf(page, PAGES));

  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 6 pages');
  await expect(card.locator('.thumb img[src]').first()).toBeVisible(); // pages are drawn
  const box = (n: number) => card.getByRole('checkbox', { name: `Page ${n}`, exact: true });
  // Three pages spread through the file, not the first (often a cover).
  for (const n of [2, 4, 5]) await expect(box(n)).toBeChecked();
  for (const n of [1, 3, 6]) await expect(box(n)).not.toBeChecked();
  // At most five pages at once.
  await box(2).uncheck();
  for (const n of [1, 3, 6]) await box(n).check();
  await expect(box(2)).toBeDisabled();
  await expect(card.locator('.picked')).toContainText('up to 5 pages at once');
  // The strip's one tab stop never rests on a disabled page (Tab would skip the whole strip).
  await expect(card.locator('.thumb input[tabindex="0"]:enabled')).toHaveCount(1);
  for (const n of [1, 3, 5, 6]) await box(n).uncheck();
  await box(2).check();
  // The strip is one tab stop; arrow keys move between its pages.
  await expect(card.locator('.thumb input[tabindex="0"]')).toHaveCount(1);
  await box(2).focus();
  await page.keyboard.press('ArrowRight');
  await expect(box(3)).toBeFocused();

  // Everything the page requests while trying pages: only its own files (engine, models).
  const requests: string[] = [];
  const onRequest = (request: { method(): string; url(): string }) =>
    requests.push(`${request.method()} ${request.url()}`);
  page.on('request', onRequest);
  await card.getByRole('button', { name: 'Try 2 pages' }).click();
  const samples = card.locator('.sample');
  await expect(samples).toHaveCount(2, { timeout: 120_000 });
  page.off('request', onRequest);
  const origin = new URL(page.url()).origin;
  expect(requests.filter((r) => !r.startsWith(`GET ${origin}/`) && !r.includes(' blob:'))).toEqual([]);
  await expect(samples.nth(0)).toContainText('Page 2');
  await expect(samples.nth(0)).toContainText('quick brown fox');
  await expect(samples.nth(0)).toContainText(/\d+% confidence/);
  await expect(samples.nth(1)).toContainText('Page 4');
  await expect(samples.nth(1)).toContainText('black quartz');

  // The sample is a searchable PDF of just those pages, with the old invisible text gone.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: /sample pdf/i }).click(),
  ]);
  const sample = await pageTexts(new Uint8Array(await readFile(await download.path())));
  expect(sample).toHaveLength(2);
  expect(sample[0]).toContain('quick brown fox');
  expect(sample.join(' ')).not.toContain(OLD_PAGE_TEXT);
  // Trying pages is not counted, and nothing is saved for resume.
  expect(events).toEqual([]);
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
  expect(databases).not.toContain('ocr-jobs');

  // A setting change makes the try out of date: its results go, with a note to try again.
  const reread = page.getByLabel('Re-read pages that already have real text');
  await reread.check();
  await expect(samples).toHaveCount(0);
  await expect(card.locator('.sample-status')).toContainText('Settings changed');
  await reread.uncheck();

  await card.getByRole('button', { name: 'Convert all 6 pages' }).click();
  await expect(page.locator('.job.done')).toContainText('Done - 6 pages', { timeout: 120_000 });
  await expect.poll(() => events.length).toBe(1); // the conversion itself, once

  const summary = card.locator('.summary');
  await expect(summary.locator('.stat').filter({ hasText: /^Pages/ })).toContainText('6 read');
  await expect(summary.locator('.stat').filter({ hasText: /^Size/ })).toContainText(/vs \d+ KB original/);
  await summary.getByText('Details').click();
  await expect(summary.locator('.meter')).toHaveCount(2);
  await expect(summary.locator('.bar')).toHaveCount(6);
  await summary.locator('.chart').focus();
  await page.keyboard.press('Home');
  await expect(summary.locator('.readout')).toHaveText(/^Page 1: \d+% confidence$/);
  const words = await summary.locator('.totals div').filter({ hasText: 'Words' }).locator('dd').textContent();
  expect(Number(words?.replace(/,/g, ''))).toBeGreaterThan(20);
});

test('an encrypted PDF is reported before anything is converted', async ({ page }) => {
  await page.goto('/');
  const doc = await PDFDocument.create();
  doc.addPage();
  // An /Encrypt dictionary the empty user password doesn't open (here it has no /U) is refused.
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 }),
  );
  await drop(page, 'locked.pdf', await doc.save({ useObjectStreams: false }));
  await expect(page.locator('.job.error')).toContainText('password-protected or encrypted');
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a PDF whose owner forbids changes is reported before anything is converted', async ({ page }) => {
  await page.goto('/');
  const locked = readFileSync(
    new URL('../packages/core/test/fixtures/encrypted/no-modify.pdf', import.meta.url),
  );
  await drop(page, 'no-changes.pdf', new Uint8Array(locked));
  await expect(page.locator('.job.error')).toContainText("owner doesn't allow changing it");
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a PDF without pages is reported when dropped', async ({ page }) => {
  await page.goto('/');
  // pdf-lib would add a blank page on save; pdf.js reports 1 page for such a file anyway.
  await drop(page, 'empty.pdf', await (await PDFDocument.create()).save({ addDefaultPage: false }));
  await expect(page.locator('.job.error')).toContainText('no pages');
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a damaged PDF is reported in plain words', async ({ page }) => {
  await page.goto('/');
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdf = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  // Cut off before the cross-reference table and trailer (QA file f04). pdf-lib reads what is left;
  // pdf.js refuses it with "Invalid PDF structure."
  await drop(page, 'damaged.pdf', Buffer.from(pdf.slice(0, pdf.lastIndexOf('\nxref\n') + 1), 'latin1'));
  const card = page.locator('.job.error');
  await expect(card).toContainText("This PDF can't be read");
  await expect(card).not.toContainText(/invalid|structure|parse|offset/i);
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a damaged page list: every page viewers show is converted, each with its own text', async ({
  page,
}) => {
  await page.goto('/');
  // Page 2 lacks /Type /Page (pdf-lib alone skips it) and page 1's object is listed again as page 3
  // (one object, so one text layer). ADR 20.
  const doc = await PDFDocument.load(
    await makeScannedPdf(page, [PAGES[1] as FixturePage, PAGES[2] as FixturePage]),
  );
  const [first, second] = doc.getPages();
  if (!first || !second) throw new Error('fixture failed');
  second.node.delete(PDFName.of('Type'));
  doc.catalog.Pages().set(PDFName.of('Kids'), doc.context.obj([first.ref, second.ref, first.ref]));
  doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(3));
  await drop(page, 'damaged.pdf', await doc.save({ useObjectStreams: false, addDefaultPage: false }));

  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 3 pages');
  await card.getByRole('button', { name: 'Convert all 3 pages' }).click();
  await expect(page.locator('.job.done')).toContainText('Done - 3 pages', { timeout: 120_000 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  const after = await pageTexts(new Uint8Array(await readFile(await download.path())));
  expect(after).toHaveLength(3);
  expect(after.join(' ')).not.toContain(OLD_PAGE_TEXT);
  expect(after[0]).toContain('quick brown fox');
  expect(after[0]?.match(/quick brown fox/g)).toHaveLength(1);
  expect(after[1]).toContain('five dozen liquor jugs');
  expect(after[1]).not.toContain('quick brown fox');
  expect(after[2]).toBe(after[0]);
});

test('several files wait together: one preview at a time, and convert them all at once', async ({ page }) => {
  await page.goto('/');
  const one = await makeScannedPdf(page, [PAGES[1] as FixturePage]);
  const two = await makeScannedPdf(page, [PAGES[2] as FixturePage, PAGES[3] as FixturePage]);
  await page.setInputFiles('#file', [
    { name: 'one.pdf', mimeType: 'application/pdf', buffer: Buffer.from(one) },
    { name: 'two.pdf', mimeType: 'application/pdf', buffer: Buffer.from(two) },
  ]);
  const [first, second] = [page.locator('.job').nth(0), page.locator('.job').nth(1)];
  await expect(first.locator('.thumb')).toHaveCount(1); // the first file opens straight away
  await expect(second.locator('.thumb')).toHaveCount(0);

  await second.getByRole('button', { name: 'Preview pages' }).click();
  await expect(second.locator('.thumb')).toHaveCount(2);
  await expect(first.locator('.thumb')).toHaveCount(0); // its preview closed
  await expect(first.getByRole('button', { name: 'Preview pages' })).toBeVisible();

  await page.getByRole('button', { name: 'Convert all 2 files' }).click();
  await expect(page.locator('#batch')).toBeHidden();
  await expect(page.locator('.job.done')).toHaveCount(2, { timeout: 120_000 });
});

test('a waiting file can be removed', async ({ page }) => {
  await page.goto('/');
  await drop(page, 'unwanted.pdf', await makeScannedPdf(page, [PAGES[1] as FixturePage]));
  await expect(page.locator('.job .thumb')).toHaveCount(1);
  // From the keyboard: focus is on Remove, and must not be lost when its card goes. (A mouse click
  // doesn't focus a button in WebKit, so there is no focus to keep there.)
  await page.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.job')).toHaveCount(0);
  await expect(page.locator('#file')).toBeFocused();
});
