// Page views (ADR 76): Cloudflare's script loads under the production CSP at the site's own address only,
// never under Global Privacy Control, and its reports hold nothing of a file. The built site is served
// here as if from its real address; Cloudflare's script is the real one, and its reports go nowhere. The one
// it sends as a page is left is caught in the page: Playwright doesn't always see that, and could let it out.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, expect, test } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };
import { makeScannedPdf } from './fixtures';

const SCRIPT = 'https://static.cloudflareinsights.com/**';
const dist = join(import.meta.dirname, '../apps/web/dist');
const site = brand.siteUrl.replace(/\/+$/, '');
// A service worker's own requests would go past the routes below, to the live site.
test.use({ serviceWorkers: 'block' });
// The page may still be fetching the engine when a test ends.
test.afterEach(({ context }) => context.unrouteAll({ behavior: 'ignoreErrors' }));

/** Serves the built site at its real address, under its real CSP. Returns what Cloudflare would be sent. */
async function asLive(context: BrowserContext) {
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1];
  if (!csp || csp.includes('%')) throw new Error('built _headers has no filled-in CSP');
  const scripts: string[] = [];
  const reports: string[] = [];
  await context.route(`${site}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    return route.fulfill({
      path: join(dist, pathname.endsWith('/') ? `${pathname}index.html` : pathname),
      headers: { 'content-security-policy': csp },
    });
  });
  await context.route('https://cloudflareinsights.com/**', async (route) => {
    reports.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 204,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    });
  });
  await context.exposeFunction('reported', (body: string) => void reports.push(body));
  await context.addInitScript(() => {
    navigator.sendBeacon = (_url, body) => {
      void new Response(body).text().then((window as unknown as { reported(text: string): void }).reported);
      return true;
    };
  });
  context.on('request', (request) => {
    if (request.url().startsWith('https://static.cloudflareinsights.com/')) scripts.push(request.url());
  });
  return { scripts, reports: () => reports.filter(Boolean) };
}

test('a visit is counted, with nothing of the file or of the address after "?"', async ({
  page,
  context,
}) => {
  const { reports } = await asLive(context);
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
  // Leaving sends the second report, the one that names elements of the page.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await expect
    .poll(() => reports().find((report) => JSON.parse(report).eventType === 3))
    .toMatch(/"element"/);
  await page.goto(`${site}/fix-bad-ocr-pdf/`); // a guide is counted too
  await expect.poll(() => reports().some((report) => report.includes('/fix-bad-ocr-pdf/'))).toBe(true);
  expect(reports().join()).not.toMatch(/private|page view test/i);
  expect(await context.cookies()).toEqual([]);
});

test('under Global Privacy Control the script is not even fetched', async ({ page, context }) => {
  const { scripts, reports } = await asLive(context);
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true }),
  );
  await page.goto(`${site}/`);
  await page.waitForTimeout(1500);
  expect(scripts).toEqual([]);
  expect(reports()).toEqual([]);
});

test('at any other address nothing is counted', async ({ page, context }) => {
  const { scripts } = await asLive(context);
  await page.goto('/');
  await page.waitForTimeout(1500);
  expect(scripts).toEqual([]);
});

test('a script that is not the pinned one is refused', async ({ page, context }) => {
  const { reports } = await asLive(context);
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

test('the tool works though the loader is blocked, as an ad blocker might', async ({ page }) => {
  await page.route('**/outside.js', (route) => route.abort());
  await page.goto('/');
  const pdf = await makeScannedPdf(page, [{ lines: ['Page view test page.'] }]);
  await page.setInputFiles('#file', { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
  await expect(page.locator('.job-status')).toHaveText('Ready - 1 page', { timeout: 30_000 });
});
