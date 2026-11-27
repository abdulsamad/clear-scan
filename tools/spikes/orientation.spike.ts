import { test } from '@playwright/test';
import { record } from './record';

test('orientation retry', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'accuracy is engine-independent; one browser is enough');
  await page.goto('/spikes/orientation.html');
  const synthetic = await page.evaluate(() => window.spike.synthetic?.([1, 2, 3, 4, 5, 6] as never));
  let real: unknown = 'skipped: set SPIKE_PDF to a real scanned PDF';
  if (process.env.SPIKE_PDF) {
    await page.setInputFiles('#file', process.env.SPIKE_PDF);
    real = await page.evaluate(() => window.spike.real?.(40 as never));
  }
  record('orientation', browserName, { synthetic, real });
});
