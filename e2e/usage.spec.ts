// The anonymous usage counter (ADR 0013): one coarse event per finished job, nothing identifying,
// none at all under Global Privacy Control, and nothing stored on the device for it.

import { expect, type Page, test } from '@playwright/test';
import { convert, makeScannedPdf } from './fixtures';

/** Every body the page sends to /api/event. */
function captureEvents(page: Page): string[] {
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/event') bodies.push(request.postData() ?? '');
  });
  return bodies;
}

async function runOneJob(page: Page, name: string) {
  const input = await makeScannedPdf(page, [{ lines: ['Usage counter test page.'] }]);
  await page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(input) });
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
}

test('a finished job sends one coarse event and nothing identifying', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await runOneJob(page, 'private-contract-2026.pdf');

  await expect.poll(() => events.length).toBe(1);
  const body = events[0] ?? '';
  expect(JSON.parse(body)).toEqual({ outcome: 'done', megabytes: 1, pages: 10, languages: 1 });
  expect(body).not.toContain('private-contract');
  // Counting stores nothing on the device (only the language choice and options the visitor set).
  const stored = await page.evaluate(() => Object.keys(localStorage));
  expect(stored.filter((key) => /usage|count/i.test(key))).toEqual([]);
});

test("a visit from PolyChat's link adds only that site's name", async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/?utm_source=polychat&utm_medium=referral&utm_campaign=someone');
  await runOneJob(page, 'private-contract-2026.pdf');

  await expect.poll(() => events.length).toBe(1);
  expect(JSON.parse(events[0] ?? '')).toEqual({
    outcome: 'done',
    megabytes: 1,
    pages: 10,
    languages: 1,
    from: 'polychat',
  });
});

test('nothing is sent under Global Privacy Control', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
      configurable: true,
      get: () => true,
    });
  });
  const events = captureEvents(page);
  await page.goto('/?utm_source=polychat');
  await runOneJob(page, 'gpc.pdf');
  await page.waitForTimeout(500);
  expect(events).toEqual([]);
});
