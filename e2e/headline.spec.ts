import { expect, type Page, test } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };
import { convert, makeScannedPdf } from './fixtures';

// The headline's story (ADR 77).

const story = (page: Page) => page.locator('.story');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

/** Skips to the end of the telling being shown. */
async function finish(page: Page): Promise<void> {
  await expect(story(page)).toBeAttached({ timeout: 10_000 });
  await page.evaluate(() => {
    for (const animation of document.querySelector('.story')!.getAnimations({ subtree: true }))
      animation.finish();
  });
  await expect(story(page)).toHaveCount(0);
  await expect(heading(page)).toHaveCSS('opacity', '1');
}

async function addFile(page: Page): Promise<void> {
  const buffer = Buffer.from(await makeScannedPdf(page, [{ lines: ['Hello scan'] }]));
  await page.setInputFiles('#file', { name: 'scan.pdf', mimeType: 'application/pdf', buffer });
  await expect(page.locator('.job')).toBeVisible();
}

test('the headline tells its story twice, then stays still', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await expect(story(page)).toBeAttached({ timeout: 10_000 });
  await expect(heading(page)).toHaveText(`${brand.tagline}Copy, paste, done.`); // once: the copies are not text
  await expect(story(page)).toHaveText('');
  await finish(page);
  await page.clock.fastForward(7_000);
  await finish(page);
  // Not even after scrolling away and back, a while later.
  await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await page.waitForTimeout(200);
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(200);
  await page.clock.fastForward(200_000);
  await page.waitForTimeout(500);
  await expect(story(page)).toHaveCount(0);
});

test('a file ends the story for good, and after converting one it is told once', async ({ context }) => {
  // Each visit is a new tab: a reload returns to where the page was scrolled, with the headline out of view.
  const first = await context.newPage();
  await first.goto('/');
  await expect(story(first)).toBeAttached({ timeout: 10_000 });
  await addFile(first);
  await expect(story(first)).toHaveCount(0);
  await expect(heading(first)).toHaveCSS('opacity', '1');
  await first.close();

  // Added but not converted: told again on the next visit.
  const second = await context.newPage();
  await second.goto('/');
  await expect(story(second)).toBeAttached({ timeout: 10_000 });
  await addFile(second);
  await convert(second);
  await expect(second.locator('.job.done')).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => second.evaluate(() => localStorage.getItem('ocr-used'))).toBe('1');
  await second.close();

  const third = await context.newPage();
  await third.clock.install();
  await third.goto('/');
  await finish(third);
  await third.clock.fastForward(200_000);
  await third.waitForTimeout(500);
  await expect(story(third)).toHaveCount(0);
});

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('the headline stays as it is written', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(3_500);
    await expect(story(page)).toHaveCount(0);
  });
});
