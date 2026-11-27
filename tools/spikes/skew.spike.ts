import { test } from '@playwright/test';
import { record } from './record';

test('rotateAuto on skewed scans', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'accuracy is engine-independent; one browser is enough');
  await page.goto('/spikes/skew.html');
  const rows = await page.evaluate(() => window.spike.run?.([0, 1, 2, 3, 5] as never, [1, 2, 3] as never));
  record('skew', browserName, rows);
});
