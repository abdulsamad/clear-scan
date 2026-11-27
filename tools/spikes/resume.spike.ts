import { test } from '@playwright/test';
import { record } from './record';

// 1,244 pages, ~40 KB text layer + ~3 KB text per page (measured sizes from a real journal).
test('IndexedDB page store overhead', async ({ page, browserName }) => {
  await page.goto('/spikes/resume.html');
  const result = await page.evaluate(() =>
    window.spike.run?.(1244 as never, 40_000 as never, 3_000 as never),
  );
  record('resume', browserName, result);
});
