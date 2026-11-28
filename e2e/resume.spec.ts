import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { type FixturePage, makeScannedPdf } from './fixtures';

// Long enough that the first run is far from done when its tab closes. WebKit gets fewer pages: its
// memory grows by about one rendered page image (~25 MB) per page during a run, and 96 pages run twice
// hit 7 GB in a 2-CPU, 7 GB Linux container, the size of a CI runner. 32 still leaves the first run
// most of its pages to go, even with 8 workers.
const pageCount = (browserName: string) => (browserName === 'webkit' ? 32 : 96);

const fixturePages = (count: number): FixturePage[] =>
  Array.from({ length: count }, (_, i) => ({
    lines: [
      `This is page ${i + 1} of the resume test document.`,
      'The quick brown fox jumps over the lazy dog.',
    ],
  }));

async function drop(page: Page, pdf: Uint8Array) {
  await page.setInputFiles('#file', {
    name: 'long.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf),
  });
}

async function downloadText(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /text file/i }).click(),
  ]);
  return readFile(await download.path(), 'utf8');
}

const savedPageCount = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('ocr-jobs');
        open.onerror = () => resolve(-1);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('pages')) return resolve(0);
          const count = db.transaction('pages').objectStore('pages').count();
          count.onsuccess = () => {
            resolve(count.result);
            db.close();
          };
        };
      }),
  );

test('resumes after the tab closes and gives the same result', async ({ browser, browserName, baseURL }) => {
  test.slow();
  const pages = pageCount(browserName);
  const context = await browser.newContext({ baseURL: baseURL ?? '' });
  const first = await context.newPage();
  await first.goto('/');
  const pdf = await makeScannedPdf(first, fixturePages(pages));

  // Start, let some pages finish, then close the tab mid-run (far from done by then).
  await drop(first, pdf);
  await expect(first.locator('.job-status')).toContainText(new RegExp(`Page [1-9]\\d* of ${pages}`), {
    timeout: 90_000,
  }); // >= 1 page saved
  await expect(first.locator('.job-detail')).toContainText('Progress is saved');
  await first.close({ runBeforeUnload: false });

  // A new tab in the same browser profile: drop the same file again.
  const second = await context.newPage();
  await second.goto('/');
  expect(await savedPageCount(second)).toBeGreaterThanOrEqual(1);
  await drop(second, pdf);
  await expect(second.locator('.job.done')).toBeVisible({ timeout: 240_000 });
  await expect(second.locator('.job-detail')).toContainText(/\d+ pages? restored from an earlier run/);
  const resumedText = await downloadText(second);

  // Downloading the searchable PDF clears the saved progress.
  const [pdfDownload] = await Promise.all([
    second.waitForEvent('download'),
    second.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  await pdfDownload.path();
  await expect.poll(() => savedPageCount(second)).toBe(0);
  await context.close();

  // Control: an uninterrupted run in a fresh profile gives exactly the same text.
  const fresh = await browser.newContext({ baseURL: baseURL ?? '' });
  const control = await fresh.newPage();
  await control.goto('/');
  await drop(control, pdf);
  await expect(control.locator('.job.done')).toBeVisible({ timeout: 240_000 });
  await expect(control.locator('.job-detail')).not.toContainText('restored');
  expect(await downloadText(control)).toBe(resumedText);
  await fresh.close();
});
