// Regenerates the app's screenshots from the real built site. Run after UI changes:
// `pnpm build && pnpm readme:screenshots` for all of them, or `... readme` or `... phone` for one set.
//   readme: docs/media/app-{light,dark}.jpg, one file finished, one mid-run. The PDFs are generated test
//           scans (e2e/fixtures.ts), so no real document ever appears.
//   phone:  apps/web/public/screenshot-*.jpg, for the manifest (ADR 75; listed in brand-assets.ts). Only
//           the built-in sample appears in them.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import { type FixturePage, makeScannedPdf } from '../e2e/fixtures.ts';

const root = join(import.meta.dirname, '..');
const outDir = join(root, 'docs/media');
const publicDir = join(root, 'apps/web/public');
const only = process.argv[2];
if (only && only !== 'readme' && only !== 'phone') throw new Error(`unknown set of screenshots: ${only}`);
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

/** Chrome wants 320 to 3840 pixels a side, no longer than 2.3 times as wide, all in one shape. */
async function shootPhone(browser: Browser): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  // One worker, as on a small phone: the time on the card should not promise a desktop's speed.
  await context.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2 }));
  const tab = await context.newPage();
  const shoot = async (name: string) => {
    const path = join(publicDir, `screenshot-${name}.jpg`);
    await tab.screenshot({ path, type: 'jpeg', quality: 82 });
    console.log(`apps/web/public/screenshot-${name}.jpg`);
  };
  await tab.goto(URL);
  await tab.evaluate(() => document.fonts.ready);
  await shoot('start');

  await tab.locator('#try-sample').tap();
  await tab.locator('.job.ready .convert').tap();
  const card = tab.locator('.job.done');
  await card.waitFor({ timeout: 120_000 });
  await card.evaluate((el) => {
    const bar = document.querySelector('.topbar')?.getBoundingClientRect().height ?? 0;
    scrollTo({ top: el.getBoundingClientRect().top + scrollY - bar - 16, behavior: 'instant' });
  });
  await tab.waitForTimeout(1000); // its parts fade in
  await shoot('done');

  await card.getByRole('button', { name: 'Compare pages' }).tap();
  const compare = card.getByRole('dialog');
  await compare.locator('.compare-pane.result .textLayer span').first().waitFor({ state: 'attached' });
  await compare.locator('.compare-find-open').tap();
  await compare.locator('.compare-query').fill('mummy');
  await tab.waitForTimeout(2500); // the other pages are read, and the match is scrolled to
  await shoot('compare');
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
    if (only !== 'phone') {
      await shoot(browser, 'light');
      await shoot(browser, 'dark');
    }
    if (only !== 'readme') await shootPhone(browser);
  } finally {
    await browser.close();
  }
} finally {
  if (server.pid && server.exitCode === null) process.kill(-server.pid); // the whole group: pnpm and the vite server it started
}
