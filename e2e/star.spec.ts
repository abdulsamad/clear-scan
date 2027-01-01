// Asking for a star on GitHub (ADR 78): once, on the tenth file of one's own, and never beside the offer of the app.

import { expect, type Page, test } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };
import { ASK_FROM, STAR_KEY, USED_KEY } from '../apps/web/src/star';
import { convert, makeScannedPdf } from './fixtures';

const star = (page: Page) => page.locator('.job-hint.star');
const asked = (page: Page) => page.evaluate((key) => localStorage.getItem(key), STAR_KEY);
/** Long enough for the line to have shown, had it been going to. */
const settled = (page: Page) => page.waitForTimeout(2500);

/** Opens the page as someone who has converted `files` of their own. */
async function open(page: Page, files: number) {
  await page.goto('/');
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [USED_KEY, String(files)] as const);
  await page.reload();
}
async function finish(page: Page, name: string) {
  const pdf = await makeScannedPdf(page, [{ lines: ['The quick brown fox jumps over the lazy dog.'] }]);
  await page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
  await convert(page);
  const card = page.locator('.job.done', { hasText: name });
  await expect(card).toBeVisible({ timeout: 120_000 });
  return card;
}

test('asked on the tenth file, after its download, without moving the card; "Not now" is for good', async ({
  page,
}) => {
  await open(page, ASK_FROM - 2);
  const ninth = await finish(page, 'ninth.pdf');
  await ninth.getByRole('link', { name: /searchable pdf/i }).click();
  await settled(page);
  await expect(star(page)).toHaveCount(0);

  const tenth = await finish(page, 'tenth.pdf');
  await expect(star(page)).toHaveCount(0); // not before a download
  await tenth.getByRole('link', { name: /searchable pdf/i }).click();
  await expect(star(page)).toBeHidden();
  expect(await asked(page)).toBeNull(); // not seen yet
  await page.waitForTimeout(600); // its room has opened, with the click
  const top = () => tenth.locator('.summary').evaluate((el) => el.getBoundingClientRect().top + scrollY);
  const before = await top();
  await expect(star(page)).toBeVisible();
  expect(await top()).toBe(before);
  await expect(tenth.locator('.actions + .star .hint-text')).toHaveText(
    `${brand.name} is free, and I build it on my own. If it helps you, a star helps others find it.`,
  );
  expect(await asked(page)).not.toBeNull();

  await star(page).getByRole('button', { name: 'Not now' }).focus();
  await page.keyboard.press('Enter');
  await expect(star(page)).toHaveCount(0);
  await expect(tenth.getByRole('button', { name: 'Compare pages' })).toBeFocused();

  await page.reload();
  const eleventh = await finish(page, 'eleventh.pdf');
  await eleventh.getByRole('link', { name: /searchable pdf/i }).click();
  await settled(page);
  await expect(star(page)).toHaveCount(0);
});

test('the link opens the repository in a new tab, and the line has done its work', async ({
  page,
  context,
}) => {
  await context.route(`${brand.repoUrl}**`, (route) => route.fulfill({ body: 'the repository' }));
  await open(page, ASK_FROM - 1);
  const card = await finish(page, 'scan.pdf');
  await card.getByRole('link', { name: /text file/i }).click();
  const opened = context.waitForEvent('page');
  await star(page).getByRole('link', { name: 'Star on GitHub' }).click();
  expect((await opened).url()).toBe(brand.repoUrl);
  await expect(star(page)).toHaveCount(0);
});

test('not after the sample, which is not counted either', async ({ page }) => {
  await open(page, ASK_FROM);
  await page.locator('#try-sample').click();
  await convert(page);
  const card = page.locator('.job.done');
  await expect(card).toBeVisible({ timeout: 120_000 });
  await card.getByRole('link', { name: /searchable pdf/i }).click();
  await settled(page);
  await expect(star(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), USED_KEY)).toBe(String(ASK_FROM));
});

test.describe('on a phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium emulates a touch screen here');
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('a card offers the app or asks for a star, not both: the star waits for another file', async ({
    page,
  }) => {
    await open(page, ASK_FROM - 1);
    await page.evaluate(() =>
      dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt() {} })),
    );
    const tenth = await finish(page, 'tenth.pdf');
    await tenth.getByRole('link', { name: /searchable pdf/i }).tap();
    await tenth.locator('.install').getByRole('button', { name: 'Not now' }).tap();
    await tenth.getByRole('link', { name: /text file/i }).tap();
    await settled(page);
    await expect(star(page)).toHaveCount(0);

    const eleventh = await finish(page, 'eleventh.pdf');
    await eleventh.getByRole('link', { name: /searchable pdf/i }).tap();
    await expect(star(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    for (const control of await star(page).locator('a, button').all())
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });
});
