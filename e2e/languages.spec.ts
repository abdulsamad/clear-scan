import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { convert, makeScannedPdf } from './fixtures';

/** Apply the production Content-Security-Policy (from the built _headers file) to page loads. */
async function withProductionCsp(page: Page) {
  const headers = readFileSync(join(import.meta.dirname, '../apps/web/dist/_headers'), 'utf8');
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1];
  if (!csp || csp.includes('%')) throw new Error('built _headers has no filled-in CSP');
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
  });
}

async function chooseLanguages(page: Page, searches: string[]) {
  await page.getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog', { name: 'Document languages' });
  await expect(dialog).toBeVisible();
  // Start from a clean slate, then tick each language by searching and pressing Enter.
  for (const box of await dialog.getByRole('checkbox', { checked: true }).all()) await box.uncheck();
  for (const query of searches) {
    await dialog.getByRole('searchbox').fill(query);
    await dialog.getByRole('searchbox').press('Enter');
  }
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
}

test('language choice is shown and remembered', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#langs-chosen')).toHaveText('English');
  await chooseLanguages(page, ['english', 'fren']);
  await expect(page.locator('#langs-chosen')).toHaveText('English, French');
  await page.reload();
  await expect(page.locator('#langs-chosen')).toHaveText('English, French');
});

test('downloadable languages explain the download before anything is fetched', async ({ page }) => {
  const cdnRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('cdn.jsdelivr.net')) cdnRequests.push(r.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog', { name: 'Document languages' });
  await dialog.getByRole('searchbox').fill('welsh');
  await dialog.getByRole('checkbox', { name: /Welsh/ }).check();
  await expect(dialog.locator('#langs-note')).toContainText('cdn.jsdelivr.net');
  await expect(dialog.locator('#langs-note')).toContainText('Your PDFs never leave this computer');
  expect(cdnRequests).toEqual([]);
});

test('reads French text with the bundled French model', async ({ page }) => {
  await page.goto('/');
  await chooseLanguages(page, ['fren']);
  const pdf = await makeScannedPdf(page, [
    {
      lines: ['Le château était très beau au mois de décembre.', 'Les élèves ont étudié à la bibliothèque.'],
    },
  ]);
  await page.setInputFiles('#file', {
    name: 'fr.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /text file/i }).click(),
  ]);
  const text = readFileSync(await download.path(), 'utf8');
  for (const word of ['château', 'très', 'décembre', 'élèves', 'étudié', 'bibliothèque']) {
    expect(text).toContain(word);
  }
});

test('under the production CSP, a CDN language downloads and verifies; other hosts stay blocked', async ({
  page,
}) => {
  test.slow(); // downloads a model from jsDelivr
  await withProductionCsp(page);
  await page.goto('/');
  // Cherokee (375 KB) is not bundled, so it must come from the pinned jsDelivr folder. Picking it
  // already starts the download (the page preloads chosen languages).
  const modelRequest = page.waitForResponse((r) => r.url().endsWith('/chr.traineddata'));
  await chooseLanguages(page, ['english', 'cheroke']);
  const pdf = await makeScannedPdf(page, [{ lines: ['The quick brown fox jumps over the lazy dog.'] }]);
  await page.setInputFiles('#file', {
    name: 'en.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf),
  });
  await convert(page);
  expect((await modelRequest).ok()).toBe(true);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });

  const blocked = await page.evaluate(async () => {
    const attempt = async (url: string) =>
      fetch(url).then(
        () => 'allowed',
        () => 'blocked',
      );
    return {
      otherHost: await attempt('https://example.com/'),
      otherJsdelivrPath: await attempt('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/package.json'),
    };
  });
  expect(blocked).toEqual({ otherHost: 'blocked', otherJsdelivrPath: 'blocked' });
});
