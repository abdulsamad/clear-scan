import { expect, test } from '@playwright/test';
import { record } from './record';

// Measures OCR throughput while the page is visible, hidden (window minimised), and visible again.
// Runs headed (a browser window appears) because headless browsers are never "hidden".
// Playwright normally disables Chromium's background throttling; we re-enable it so the
// browser behaves like an ordinary Chrome install.
test.use({
  headless: false,
  launchOptions: {
    ignoreDefaultArgs: [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  },
});

test('hidden page throughput', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium' || !process.env.SPIKE_PDF, 'Chromium + SPIKE_PDF only');
  await page.goto('/');
  await page.setInputFiles('#file', process.env.SPIKE_PDF as string);
  await expect(page.locator('.job-status')).toContainText(/Page \d+ of/, { timeout: 180_000 });

  const pagesDone = async () =>
    Number(
      (await page.locator('.job-status').textContent())?.match(/Page ([\d,]+) of/)?.[1]?.replace(/,/g, '') ??
        Number.NaN,
    );
  const measure = async (label: string, ms: number) => {
    const before = await pagesDone();
    const started = Date.now();
    await new Promise((r) => setTimeout(r, ms));
    const after = await pagesDone();
    const seconds = (Date.now() - started) / 1000;
    return {
      label,
      hidden: await page.evaluate(() => document.hidden),
      pages: after - before,
      pagesPerMinute: Math.round(((after - before) / seconds) * 60),
    };
  };

  // Minimise the window through the DevTools protocol: the page becomes genuinely hidden.
  // (A second Playwright page opens as a separate window, so it can't hide this one.)
  const cdp = await context.newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const setState = (windowState: 'minimized' | 'normal') =>
    cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState } });

  const rows = [await measure('visible', 60_000)];
  await setState('minimized');
  rows.push(await measure('minimized (hidden)', 120_000));
  await setState('normal');
  await page.bringToFront();
  rows.push(await measure('visible again', 60_000));
  await page.getByRole('button', { name: 'Cancel' }).click();
  record('background', browserName, rows);
});
