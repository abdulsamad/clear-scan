import { execFileSync } from 'node:child_process';
import { test } from '@playwright/test';
import { record } from './record';

/** Resident memory (MB) of every Playwright-launched browser process (one browser runs at a time). */
function playwrightBrowsersRssMb(): number {
  const out = execFileSync('ps', ['-Ao', 'rss=,command='], { encoding: 'utf8' });
  let kb = 0;
  for (const line of out.split('\n')) {
    if (line.includes('ms-playwright')) kb += Number(line.trim().split(/\s+/)[0]) || 0;
  }
  return Math.round(kb / 1024);
}

test('assembly memory on a large PDF', async ({ page, browserName }) => {
  test.skip(!process.env.SPIKE_PDF, 'set SPIKE_PDF to a large scanned PDF');
  await page.goto('/spikes/memory.html');
  await page.setInputFiles('#file', process.env.SPIKE_PDF as string);
  let peak = 0;
  const timer = setInterval(() => {
    peak = Math.max(peak, playwrightBrowsersRssMb());
  }, 500);
  const started = Date.now();
  try {
    const result = await page.evaluate(() => window.spike.run?.());
    record('memory', browserName, {
      ...(result as object),
      browserPeakRssMb: peak,
      seconds: Math.round((Date.now() - started) / 1000),
    });
  } catch (error) {
    record('memory', browserName, {
      failed: String(error),
      browserPeakRssMb: peak,
      seconds: Math.round((Date.now() - started) / 1000),
    });
  } finally {
    clearInterval(timer);
  }
});
