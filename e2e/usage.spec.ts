// The anonymous usage counter (ADR 0013): one coarse event per finished job, nothing identifying,
// none at all under Global Privacy Control, and nothing stored on the device for it.

import { expect, type Page, test } from '@playwright/test';
import { goToPage } from './comparison';
import { convert, type FixturePage, makeScannedPdf } from './fixtures';

/** Every body the page sends to /api/event. */
function captureEvents(page: Page): string[] {
  const bodies: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/event') bodies.push(request.postData() ?? '');
  });
  return bodies;
}

const drop = (page: Page, name: string, pdf: Uint8Array) =>
  page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) });

async function runOneJob(page: Page, name: string) {
  const input = await makeScannedPdf(page, [{ lines: ['Usage counter test page.'] }]);
  await drop(page, name, input);
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
}

test('a finished job sends one coarse event and nothing identifying', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await runOneJob(page, 'private-contract-2026.pdf');

  await expect.poll(() => events.length).toBe(1);
  const body = events[0] ?? '';
  // Read well, nothing tried first, not converted again: the steps and flags are all 0.
  expect(JSON.parse(body)).toEqual({
    outcome: 'done',
    megabytes: 1,
    pages: 10,
    languages: 1,
    again: 0,
    tried: 0,
    low: 0,
    blank: 0,
  });
  expect(body).not.toContain('private-contract');
  expect(body).not.toMatch(/usage counter test/i); // nor a word of the page
  // Counting stores nothing on the device (only the language choice and options the visitor set).
  const stored = await page.evaluate(() => Object.keys(localStorage));
  expect(stored.filter((key) => /usage|count/i.test(key))).toEqual([]);
});

test("a visit from PolyChat's link adds only that site's name", async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/?utm_source=polychat&utm_medium=referral&utm_campaign=someone');
  await runOneJob(page, 'private-contract-2026.pdf');

  await expect.poll(() => events.length).toBe(1);
  expect(JSON.parse(events[0] ?? '')).toEqual({
    outcome: 'done',
    megabytes: 1,
    pages: 10,
    languages: 1,
    again: 0,
    tried: 0,
    low: 0,
    blank: 0,
    from: 'polychat',
  });
});

test('the sample opens and converts like any file, but is not counted, saved or asked about (ADR 63)', async ({
  page,
}) => {
  const events = captureEvents(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Try a sample' }).click();
  const card = page.locator('.job');
  await expect(card).toContainText('sample-book-1827.pdf');
  await expect(page.locator('#try-sample')).toHaveText('No scan? Try a sample');
  await expect(card).not.toContainText('Download original');
  // Long enough to show trying a few pages too (ADR 64).
  await expect(card.getByRole('textbox', { name: /^Which pages do you want to try/ })).toHaveValue('2, 4-5');
  await expect(card.locator('.job-status')).toHaveText('Ready - 6 pages');
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  // Trying the sample is not using the site: the headline's story comes back (ADR 77).
  expect(await page.evaluate(() => localStorage.getItem('ocr-used'))).toBeNull();
  // Once there is a result, the original scan can be downloaded too.
  // It is the last thing on the card, under Details.
  await expect(card.locator('.job-body > :last-child')).toHaveText(
    'Still not convinced? Download original PDF (as it was, not converted), then compare and verify it yourself.',
  );
  const downloading = page.waitForEvent('download');
  await card.getByRole('link', { name: 'Download original PDF' }).click();
  expect((await downloading).suggestedFilename()).toBe('sample-book-1827.pdf');
  // One page comes with an old, poor text layer, which the new reading replaces.
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await goToPage(compare, 2);
  const text = (side: string) => compare.locator(`.compare-pane.${side} .textLayer`);
  await expect(text('original')).toContainText('Aeavoured');
  await expect(text('result')).toContainText('THE MUMMY');
  await expect(text('result')).not.toContainText('Aeavoured');
  await compare.getByRole('button', { name: 'Close' }).click();
  await page.waitForTimeout(500);
  expect(events).toEqual([]);

  // The result wasn't downloaded, and leaving still doesn't ask; back again, nothing is listed as unfinished.
  let asked = false;
  page.on('dialog', (dialog) => {
    asked = true;
    void dialog.accept();
  });
  await page.reload();
  expect(asked).toBe(false);
  await expect(page.locator('#langs-chosen')).toHaveText('English');
  await expect(page.locator('#unfinished')).toBeHidden();
});

for (const [width, height] of [
  [1440, 900],
  [1920, 1080],
  [390, 844],
] as const) {
  test(`the page scrolls to just above the sample's card, even while it glides, at ${width} x ${height}`, async ({
    page,
    browserName,
  }) => {
    // Glides far slower than the pages take to open, so the second scroll always comes in the middle of one. At their
    // own speed in WebKit, which gives up a smooth scroll partway under a glide of seconds.
    if (browserName !== 'webkit')
      await page.addInitScript(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          return animate.call(this, frames, { ...(options as KeyframeAnimationOptions), duration: 6000 });
        };
      });
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.locator('#try-sample').click();
    const card = page.locator('.job');
    await expect(card.locator('.review')).toBeVisible({ timeout: 30_000 });
    // At rest: every glide over, and the card's top below the top bar, near the top of the window.
    // (Not by their `finished`: WebKit never settles it for one that was cancelled.)
    const moving = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll('main *')]
            .flatMap((el) => el.getAnimations())
            .filter((a) => a.playState === 'running').length,
      );
    await expect.poll(moving, { timeout: 15_000 }).toBe(0);
    const bar = await page.locator('.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
    const top = () => card.evaluate((el) => el.getBoundingClientRect().top);
    await expect.poll(top).toBeGreaterThanOrEqual(bar);
    // Near the top; or, where the page was too short to bring it there, all of it on screen, which is
    // when it is left alone (settleArrival, main.ts).
    const settled = () =>
      card.evaluate((el, limit) => {
        const box = el.getBoundingClientRect();
        return box.top <= limit || box.bottom <= innerHeight;
      }, bar + 40);
    await expect.poll(settled).toBe(true);
  });
}

test("the sample's card never stops behind the top bar, where it counted as in view", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const card = page.locator('.job');
  const open = async (from: number) => {
    await page.goto('/');
    await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), from);
    await page.locator('#try-sample').evaluate((button: HTMLElement) => button.click());
    await expect(card.locator('.review')).toBeVisible({ timeout: 30_000 });
    // At rest: the card glides in from below, so on its way it is clear of the bar for a moment.
    const moving = () =>
      page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
    await expect.poll(moving, { timeout: 15_000 }).toBe(0);
  };
  await open(0);
  const place = await card.evaluate((el) => el.getBoundingClientRect().top + scrollY);
  // From here the card opens with its first 40 pixels behind the bar, and all the rest of it on screen.
  await open(Math.round(place) - 29);
  const bar = await page.locator('.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
  await expect.poll(() => card.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(bar);
});

test('a sample that cannot be fetched says so, and can be tried again', async ({ page }) => {
  await page.goto('/');
  await page.route('**/sample-book-1827.pdf', (route) => route.abort());
  const button = page.locator('#try-sample');
  await button.click();
  await expect(button).toHaveText("Couldn't open the sample. Try again");
  await expect(page.locator('.job')).toHaveCount(0);
  await page.unroute('**/sample-book-1827.pdf');
  await button.click();
  await expect(page.locator('.job')).toHaveCount(1);
});

test('nothing is sent under Global Privacy Control', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
      configurable: true,
      get: () => true,
    });
  });
  const events = captureEvents(page);
  await page.goto('/?utm_source=polychat');
  await runOneJob(page, 'gpc.pdf');
  await page.waitForTimeout(500);
  expect(events).toEqual([]);
});

test('a try sends nothing; the conversion says pages were tried, and roughly how many had no text', async ({
  page,
}) => {
  const events = captureEvents(page);
  await page.goto('/');
  // Every other page has nothing on it: half the pages read have no text.
  const text: FixturePage = { lines: ['The quick brown fox jumps over the lazy dog.'] };
  const empty: FixturePage = { lines: [], imageOnly: true };
  const pdf = await makeScannedPdf(page, [text, empty, text, empty, text, empty]);
  await drop(page, 'half-empty.pdf', pdf);
  const card = page.locator('.job');
  await card.locator('.review .try').click();
  await expect(card.locator('.sample-status')).toContainText('Tried pages', { timeout: 120_000 });
  await page.keyboard.press('Escape'); // the comparison a try opens
  await expect(card.getByRole('dialog')).toBeHidden();
  expect(events).toEqual([]); // a try is not a job

  await card.getByRole('button', { name: 'Convert all 6 pages' }).click();
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => events.length).toBe(1);
  expect(JSON.parse(events[0] ?? '')).toEqual({
    outcome: 'done',
    megabytes: 1,
    pages: 10,
    languages: 1,
    again: 0,
    tried: 1,
    low: 0,
    blank: 3,
  });
});

/** Russian text read in English: the easy way to get pages low on confidence (as in ux.spec.ts). */
const RUSSIAN: FixturePage = {
  lines: ['Быстрая коричневая лиса прыгает через ленивую собаку.', 'Регистрационный номер четыре восемь'],
  font: '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif',
};

test('"Convert again" is said by the second conversion, and a cancelled one says nothing of its pages', async ({
  page,
}) => {
  test.slow();
  const events = captureEvents(page);
  await page.goto('/');
  await drop(page, 'russian.pdf', await makeScannedPdf(page, [RUSSIAN, RUSSIAN]));
  await convert(page);
  const done = page.locator('.job.done');
  await expect(done).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => events.length).toBe(1);
  // Every page read with low confidence: the last step, and that is all the event says of it.
  expect(JSON.parse(events[0] ?? '')).toMatchObject({
    outcome: 'done',
    again: 0,
    tried: 0,
    low: 3,
    blank: 0,
  });

  const hint = done.locator('.job-hint');
  await hint.getByRole('button', { name: 'Change language' }).click();
  const dialog = page.getByRole('dialog', { name: 'Document languages' });
  for (const box of await dialog.getByRole('checkbox', { checked: true }).all()) await box.uncheck();
  await dialog.getByRole('searchbox').fill('russian');
  await dialog.getByRole('searchbox').press('Enter');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await hint.getByRole('button', { name: 'Convert again in Russian' }).click();
  const again = page.locator('.job.ready');
  await expect(again).toContainText('russian.pdf');
  await again.getByRole('button', { name: /^Convert/ }).click();
  await expect(page.locator('.job.done')).toHaveCount(2, { timeout: 180_000 });
  await expect.poll(() => events.length).toBe(2);
  expect(JSON.parse(events[1] ?? '')).toEqual({
    outcome: 'done',
    megabytes: 1,
    pages: 10,
    languages: 1,
    again: 1,
    tried: 0,
    low: 0,
    blank: 0,
  });

  // The same file dropped by hand is not "again", and cancelled it holds no step for its pages.
  await drop(
    page,
    'russian.pdf',
    await makeScannedPdf(
      page,
      Array.from({ length: 12 }, () => RUSSIAN),
    ),
  );
  const third = page.locator('.job.ready');
  // Cancelled by the page itself as the first page is about to be read: a click from here can come after the
  // twelfth, as the button glides to its place while they are read.
  await third.evaluate((card) => {
    const status = card.querySelector('.job-status') as HTMLElement;
    const watch = new MutationObserver(() => {
      if (!status.textContent?.startsWith('Page ')) return;
      watch.disconnect();
      card.querySelector<HTMLButtonElement>('.cancel')?.click();
    });
    watch.observe(status, { childList: true });
  });
  await third.getByRole('button', { name: /^Convert/ }).click();
  await expect(page.locator('.job.cancelled')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => events.length).toBe(3);
  const cancelled = JSON.parse(events[2] ?? '') as Record<string, unknown>;
  expect(cancelled).toMatchObject({ outcome: 'cancelled', pages: 20, languages: 1, again: 0, tried: 0 });
  expect(Object.keys(cancelled).sort()).toEqual([
    'again',
    'languages',
    'megabytes',
    'outcome',
    'pages',
    'tried',
  ]);
});
