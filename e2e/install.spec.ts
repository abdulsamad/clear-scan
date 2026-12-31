// Offering the installed app (ADR 75). Playwright can't install one, so the tests stand in for Chrome: they
// send beforeinstallprompt and answer its dialog.

import { expect, type Page, test } from '@playwright/test';
import brand from '../brand.json' with { type: 'json' };
import { ASKED_KEY } from '../apps/web/src/install';
import { convert, type FixturePage, makeScannedPdf } from './fixtures';

const FOX: FixturePage = { lines: ['The quick brown fox jumps over the lazy dog.'] };
/** Read as English, this comes out low on confidence. */
const RUSSIAN: FixturePage = {
  lines: ['Быстрая коричневая лиса прыгает через ленивую собаку.', 'Регистрационный номер четыре восемь'],
  font: '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif',
};
const QUESTION = `Scan often? Keep ${brand.name} on your home screen. It works offline, and your files still never leave your device.`;
const ADDED = 'Added. Open it from your home screen next time.';

type Answer = 'accepted' | 'dismissed';

/** Send the browser's offer. Its dialog gets `answer`, and after a no it offers again, as Chromium does. */
const offer = (page: Page, answer: Answer = 'accepted') =>
  page.evaluate((outcome) => {
    const send = (): boolean => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        userChoice: Promise.resolve({ outcome }),
        prompt: async () => {
          if (!navigator.userActivation.isActive) throw new DOMException('no tap', 'NotAllowedError');
          document.documentElement.dataset.prompts = String(
            Number(document.documentElement.dataset.prompts ?? 0) + 1,
          );
          setTimeout(outcome === 'accepted' ? () => dispatchEvent(new Event('appinstalled')) : send, 50);
        },
      });
      dispatchEvent(event);
      return event.defaultPrevented;
    };
    return send();
  }, answer);
const prompts = (page: Page) => page.evaluate(() => Number(document.documentElement.dataset.prompts ?? 0));

const line = (page: Page) => page.locator('.job-hint.install');
const link = (page: Page) => page.getByRole('button', { name: 'Install app' });

async function finish(page: Page, name = 'scan.pdf', pages = [FOX]) {
  await page.setInputFiles('#file', {
    name,
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeScannedPdf(page, pages)),
  });
  await convert(page);
  const card = page.locator('.job.done', { hasText: name });
  await expect(card).toBeVisible({ timeout: 120_000 });
  return card;
}
/** Long enough for the line to have shown, had it been going to. */
const settled = (page: Page) => page.waitForTimeout(2500);

test.describe('on a phone', () => {
  // Firefox has no mobile emulation, and neither it nor Safari sends the event.
  test.skip(({ browserName }) => browserName !== 'chromium');
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('one line after the first download, without moving what is on screen; adding says so', async ({
    page,
  }) => {
    await page.goto('/');
    expect(await offer(page)).toBe(true); // Chrome's own bar is held back
    const card = await finish(page);
    await settled(page);
    await expect(line(page)).toHaveCount(0); // not before a download

    await card.getByRole('link', { name: /searchable pdf/i }).tap();
    await expect(line(page)).toHaveCount(1);
    await expect(line(page)).toBeHidden();
    await page.waitForTimeout(600); // its room has opened, with the tap
    const places = () =>
      card
        .locator('.actions, .summary')
        .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
    const before = await places();
    await expect(line(page)).toBeVisible();
    expect(await places()).toEqual(before);
    await expect(line(page).locator('.hint-text')).toHaveText(QUESTION);
    expect(await card.locator('.actions + .install').count()).toBe(1); // right under the buttons
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    for (const button of await line(page).getByRole('button').all())
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);

    await line(page).getByRole('button', { name: 'Add' }).tap();
    await expect(line(page)).toHaveText(ADDED);
    await expect(line(page).getByRole('button')).toHaveCount(0);
    await expect(link(page)).toBeHidden();
    expect(await prompts(page)).toBe(1);
  });

  test('"Not now" from the keyboard is remembered, and the footer can still install', async ({ page }) => {
    await page.goto('/');
    await offer(page);
    const first = await finish(page);
    await first.getByRole('link', { name: /text file/i }).tap();
    const no = line(page).getByRole('button', { name: 'Not now' });
    await no.focus();
    await page.keyboard.press('Enter');
    await expect(line(page)).toHaveCount(0);
    await expect(first.getByRole('button', { name: 'Compare pages' })).toBeFocused();
    expect(await page.evaluate((key) => localStorage.getItem(key), ASKED_KEY)).not.toBeNull();

    await page.reload();
    await offer(page);
    const second = await finish(page, 'second.pdf');
    await second.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
    await link(page).tap();
    await expect(link(page)).toBeHidden();
    expect(await prompts(page)).toBe(1);
  });

  test("cancelling Chrome's dialog is a no, on one card only", async ({ page }) => {
    await page.goto('/');
    await offer(page, 'dismissed');
    const first = await finish(page);
    await first.getByRole('link', { name: /searchable pdf/i }).tap();
    await line(page).getByRole('button', { name: 'Add' }).tap();
    await expect(line(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), ASKED_KEY)).not.toBeNull();
    await page.waitForTimeout(1200);
    await expect(link(page)).toBeVisible(); // Chrome offered again

    const second = await finish(page, 'second.pdf');
    await second.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
  });

  test('not without an offer from the browser, nor after a file with a page worth checking', async ({
    page,
  }) => {
    await page.goto('/');
    const early = await finish(page);
    await early.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
    await expect(link(page)).toBeHidden();

    await offer(page);
    const low = await finish(page, 'low.pdf', [RUSSIAN]);
    await expect(low.locator('.job-detail')).toContainText('low confidence');
    await low.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
  });

  test('not after the sample', async ({ page }) => {
    await page.goto('/');
    await offer(page);
    await page.locator('#try-sample').tap();
    await convert(page);
    const card = page.locator('.job.done');
    await expect(card).toBeVisible({ timeout: 120_000 });
    await card.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
  });

  test('after a ZIP, on the first of its cards, but not after one that took a while', async ({ page }) => {
    await page.goto('/');
    await offer(page);
    await finish(page, 'one.pdf');
    await finish(page, 'two.pdf');
    // Each look at the clock is a second later, then none is, however busy the machine.
    await page.evaluate(() => {
      let now = performance.now();
      performance.now = () => (now += 1000);
    });
    await page.locator('#zip-all').tap();
    await expect(page.locator('#results-note')).toContainText('Downloaded');
    await settled(page);
    await expect(line(page)).toHaveCount(0);

    await page.evaluate(() => (performance.now = () => 0));
    await page.locator('#zip-all').tap();
    await expect(line(page)).toBeVisible();
    await expect(line(page)).toHaveCount(1);
    await expect(page.locator('.job').first().locator('.install')).toHaveCount(1);
  });

  test('asks without storage too, once in the visit', async ({ page }) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('denied', 'SecurityError');
        },
      }),
    );
    await page.goto('/');
    await offer(page);
    const card = await finish(page);
    await card.getByRole('link', { name: /searchable pdf/i }).tap();
    await line(page).getByRole('button', { name: 'Not now' }).tap();
    await expect(line(page)).toHaveCount(0);
    await card.getByRole('link', { name: /text file/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
  });

  test('never in the installed app', async ({ page }) => {
    // Playwright can't emulate display-mode.
    await page.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query) => real(query.includes('display-mode: standalone') ? 'all' : query);
    });
    await page.goto('/');
    await offer(page);
    await expect(link(page)).toBeHidden();
    const card = await finish(page);
    await card.getByRole('link', { name: /searchable pdf/i }).tap();
    await settled(page);
    await expect(line(page)).toHaveCount(0);
  });
});

test("a desktop keeps the browser's own icon, and has only the footer link", async ({ page }) => {
  await page.goto('/');
  await expect(link(page)).toBeHidden();
  expect(await offer(page, 'dismissed')).toBe(false); // left to the browser
  await expect(link(page)).toBeVisible();
  const card = await finish(page);
  await card.getByRole('link', { name: /searchable pdf/i }).click();
  await settled(page);
  await expect(line(page)).toHaveCount(0);

  await link(page).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  expect(await prompts(page)).toBe(1);
  await expect(link(page)).toBeFocused(); // Chromium offers again after a no
});
