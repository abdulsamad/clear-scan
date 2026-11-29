// The engine is preloaded while the page is idle, never for visitors saving data, and a slow first
// download shows its progress on the file's card.

import { expect, type Page, test } from '@playwright/test';
import { convert, makeScannedPdf } from './fixtures';

const ENGINE = /tesseract-core-[a-z-]+\.wasm\.js$/;

/** Pretend the visitor turned on their browser's data saver (navigator.connection.saveData). */
const saveData = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'connection', {
      configurable: true,
      get: () => ({ saveData: true, effectiveType: '4g' }),
    });
  });

test('preloads the engine and default language while idle', async ({ page }) => {
  const engine = page.waitForRequest(ENGINE, { timeout: 15_000 });
  const model = page.waitForRequest(/eng\.traineddata\.gz$/, { timeout: 15_000 });
  await page.goto('/');
  await Promise.all([engine, model]); // no file dropped
});

test('skips the preload when the visitor saves data', async ({ page }) => {
  await saveData(page);
  const requested: string[] = [];
  page.on('request', (request) => {
    if (ENGINE.test(request.url())) requested.push(request.url());
  });
  await page.goto('/');
  await page.waitForLoadState('load');
  await page.waitForTimeout(3_000); // longer than the idle fallback
  expect(requested).toEqual([]);
});

test('shows download progress while the engine is still downloading', async ({ page }) => {
  await saveData(page); // no preload: the job itself downloads
  // Hold the engine back so the download is visibly in progress.
  await page.route(ENGINE, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue();
  });
  await page.goto('/');
  const input = await makeScannedPdf(page, [{ lines: ['Progress test page.'] }]);
  await page.setInputFiles('#file', {
    name: 'one.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);

  await expect(page.locator('.job-status')).toHaveText(/^Downloading OCR engine - \d+%$/);
  await expect(page.locator('.job-detail')).toContainText('One-time download');
  await expect(page.locator('.job.done')).toContainText('Done - 1 page', { timeout: 120_000 });
});
