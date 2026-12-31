// Page views (ADR 76): Cloudflare's script loads under the production CSP at the site's own address only,
// never under Global Privacy Control, and its reports hold nothing of a file. The built site is served
// here as if from its real address; Cloudflare's script is the real one, and its reports go nowhere.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, expect, test } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };
import { makeScannedPdf } from './fixtures';

const SCRIPT = 'https://static.cloudflareinsights.com/**';
const site = brand.siteUrl.replace(/\/+$/, '');
// A service worker's own requests would go past the routes below, to the live site.
test.use({ serviceWorkers: 'block' });
// The page may still be fetching the engine when a test ends.
test.afterEach(({ context }) => context.unrouteAll({ behavior: 'ignoreErrors' }));

/** Serves the built site at its real address, under its real CSP. Returns what Cloudflare would be sent. */
async function asLive(context: BrowserContext, baseURL: string) {
  const headers = readFileSync(join(import.meta.dirname, '../apps/web/dist/_headers'), 'utf8');
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1];
  if (!csp || csp.includes('%')) throw new Error('built _headers has no filled-in CSP');
  const scripts: string[] = [];
  const reports: string[] = [];
  await context.route(`${site}/**`, async (route) => {
    const response = await route.fetch({ url: route.request().url().replace(site, baseURL) });
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
  });
  await context.route('https://cloudflareinsights.com/**', async (route) => {
    reports.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 204,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    });
  });
  context.on('request', (request) => {
    if (request.url().startsWith('https://static.cloudflareinsights.com/')) scripts.push(request.url());
  });
  return { scripts, reports: () => reports.filter(Boolean) };
}

test('a visit is counted, with nothing of the file or of the address after "?"', async ({
  page,
  context,
  baseURL,
}) => {
  const { reports } = await asLive(context, baseURL ?? '');
  await page.goto(`${site}/?utm_source=someone-private`);
  await expect.poll(() => reports().length, { timeout: 30_000 }).toBe(1);
  expect(JSON.parse(reports()[0] ?? '')).toMatchObject({ location: `${site}/` });

  const pdf = await makeScannedPdf(page, [{ lines: ['Page view test page.'] }]);
  await page.setInputFiles('#file', {
    name: 'private-contract-2026.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf),
  });
  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 1 page', { timeout: 30_000 });
  await card.click({ position: { x: 5, y: 5 } });
  await page.goto(`${site}/fix-bad-ocr-pdf/`); // leaving sends the second report; a guide is counted too
  await expect.poll(() => reports().some((report) => report.includes('/fix-bad-ocr-pdf/'))).toBe(true);
  expect(reports().join()).not.toMatch(/private|page view test/i);
  expect(await context.cookies()).toEqual([]);
});

test('under Global Privacy Control the script is not even fetched', async ({ page, context, baseURL }) => {
  const { scripts, reports } = await asLive(context, baseURL ?? '');
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true }),
  );
  await page.goto(`${site}/`);
  await page.waitForTimeout(1500);
  expect(scripts).toEqual([]);
  expect(reports()).toEqual([]);
});

test('at any other address nothing is counted', async ({ page, context, baseURL }) => {
  const { scripts } = await asLive(context, baseURL ?? '');
  await page.goto('/');
  await page.waitForTimeout(1500);
  expect(scripts).toEqual([]);
});

test('a script that is not the pinned one is refused', async ({ page, context, baseURL }) => {
  const { reports } = await asLive(context, baseURL ?? '');
  await context.route(SCRIPT, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: 'window.changed = true;',
    }),
  );
  const refused = page.waitForEvent('console', (message) => /integrity/i.test(message.text()));
  await page.goto(`${site}/`);
  await refused;
  expect(await page.evaluate(() => 'changed' in window)).toBe(false);
  expect(reports()).toEqual([]);
});
