// Regenerates the README's app screenshots (docs/media/app-{light,dark}.jpg) from the real built site:
// one file finished, one mid-run. The PDFs are generated test scans (e2e/fixtures.ts), so no real
// document ever appears. Run after UI changes: `pnpm build && pnpm readme:screenshots`.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import { type FixturePage, makeScannedPdf } from '../e2e/fixtures.ts';

const root = join(import.meta.dirname, '..');
const outDir = join(root, 'docs/media');
const PORT = 4179;
const URL = `http://localhost:${PORT}/`;

const page: FixturePage = {
  lines: ['Lorem ipsum dolor sit amet, consectetur adipiscing elit.', 'Sed do eiusmod tempor incididunt.'],
};

async function shoot(browser: Browser, colorScheme: 'light' | 'dark'): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 2000 }, // tall enough for both cards: the shot is cut from the window
    deviceScaleFactor: 2,
    colorScheme,
    reducedMotion: 'reduce', // settled cards, no half-finished entrance animations in the shot
  });
  const tab = await context.newPage();
  await tab.goto(URL);
  // Counting is irrelevant here, and the local preview has no /api/event anyway.
  await tab.route('**/api/event', (route) => route.fulfill({ status: 204 }));

  const short = await makeScannedPdf(
    tab,
    Array.from({ length: 12 }, () => page),
  );
  const long = await makeScannedPdf(
    tab,
    Array.from({ length: 240 }, () => page),
  );
  await tab.setInputFiles('#file', [
    { name: 'annual-report-1998.pdf', mimeType: 'application/pdf', buffer: Buffer.from(short) },
    { name: 'land-records-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(long) },
  ]);
  await tab.locator('#convert-all').click(); // dropped files wait for the visitor to convert them
  await tab.locator('.job.done').first().waitFor({ timeout: 120_000 });
  // Shoot the second file about a third of the way through, once the time estimate shows.
  await tab.waitForFunction(
    () => {
      const status = document.querySelectorAll('.job-status')[1]?.textContent ?? '';
      const match = /Page (\d+) of (\d+) - about/.exec(status);
      return match && Number(match[1]) / Number(match[2]) > 0.3;
    },
    undefined,
    { timeout: 180_000, polling: 100 },
  );
  await tab.mouse.move(0, 0); // no hover state
  await tab.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); // the page scrolls to new cards

  // Crop to the content column, with some of the colour field either side.
  const header = await tab.locator('.topbar').boundingBox();
  const jobs = await tab.locator('#jobs').boundingBox();
  if (!header || !jobs) throw new Error('page layout not found');
  const margin = 56;
  const x = Math.max(0, jobs.x - margin);
  const height = jobs.y + jobs.height + 40;
  if (height > 2000) throw new Error(`the cards end at ${height}px, below the window: make it taller`);
  await tab.screenshot({
    path: join(outDir, `app-${colorScheme}.jpg`),
    type: 'jpeg',
    quality: 88,
    clip: { x, y: 0, width: jobs.width + margin * 2, height },
  });
  console.log(`docs/media/app-${colorScheme}.jpg`);
  await context.close();
}

mkdirSync(outDir, { recursive: true });
const server = spawn('pnpm', ['--filter', 'web', 'preview', '--port', String(PORT), '--strictPort'], {
  cwd: root,
  stdio: 'ignore',
  detached: true,
});
try {
  for (let i = 0; ; i++) {
    if (
      await fetch(URL).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 60) throw new Error(`preview server did not start on ${URL} (run pnpm build first)`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const browser = await chromium.launch();
  try {
    await shoot(browser, 'light');
    await shoot(browser, 'dark');
  } finally {
    await browser.close();
  }
} finally {
  if (server.pid) process.kill(-server.pid); // the whole group: pnpm and the vite server it started
}
