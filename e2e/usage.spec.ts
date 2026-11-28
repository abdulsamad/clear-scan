// The anonymous usage counter (ADR 0013): one coarse event per finished job, nothing identifying,
// and none at all when the browser signals "don't track" or the visitor opts out.

import { expect, type Page, test } from '@playwright/test';
import { makeScannedPdf } from './fixtures';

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
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
}

test('a finished job sends one coarse event and nothing identifying', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await expect(page.locator('#usage-text')).toContainText('Counts anonymous totals');
  await runOneJob(page, 'private-contract-2026.pdf');

  await expect.poll(() => events.length).toBe(1);
  const body = events[0] ?? '';
  expect(JSON.parse(body)).toEqual({ outcome: 'done', megabytes: 1, pages: 10, languages: 1 });
  expect(body).not.toContain('private-contract');
});

test('nothing is sent when the browser asks sites not to track', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
      configurable: true,
      get: () => true,
    });
  });
  const events = captureEvents(page);
  await page.goto('/');
  await expect(page.locator('#usage-text')).toContainText('your browser asks sites not to track');
  await expect(page.locator('#usage-toggle')).toBeHidden();
  await runOneJob(page, 'gpc.pdf');
  await page.waitForTimeout(500);
  expect(events).toEqual([]);
});

test('the footer switch stops counting, and the choice is remembered', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await page.getByRole('button', { name: "Don't count me" }).click();
  await expect(page.locator('#usage-text')).toHaveText('Not counting your usage.');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Count me again' })).toBeVisible();
  await runOneJob(page, 'opted-out.pdf');
  await page.waitForTimeout(500);
  expect(events).toEqual([]);
});
