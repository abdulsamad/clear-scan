import { expect, type Page, test } from '@playwright/test';
import brandJson from '../brand.json' with { type: 'json' };
import { convert, type FixturePage, makeScannedPdf } from './fixtures';

// Progress in the tab title, Cancel all, unfinished work from earlier visits (ADR 47) and the hint
// that a language may be wrong.

const ENGLISH: FixturePage = {
  lines: ['The quick brown fox jumps over the lazy dog.', 'Registration Number 4815162342'],
};
/** English text read with another page's language is the easy way to get a low-confidence page. */
const RUSSIAN: FixturePage = {
  lines: ['Быстрая коричневая лиса прыгает через ленивую собаку.', 'Регистрационный номер четыре восемь'],
  font: '"DejaVu Sans", "Helvetica Neue", Arial, sans-serif',
};

const pdfOf = (page: Page, count: number, spec: FixturePage = ENGLISH) =>
  makeScannedPdf(
    page,
    Array.from({ length: count }, () => spec),
  );

const file = (name: string, pdf: Uint8Array) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(pdf),
});

/** Every title the page has had from now on, in order (a title is replaced, never appended to). */
async function recordTitles(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [document.title];
    (window as unknown as { titles: string[] }).titles = seen;
    const title = document.querySelector('title');
    if (title) new MutationObserver(() => seen.push(document.title)).observe(title, { childList: true });
  });
  return () => page.evaluate(() => (window as unknown as { titles: string[] }).titles);
}

/** Progress titles end with the product's name; the page's own, longer title (ADR 48) comes back after. */
const brand = brandJson.name;

const card = (page: Page, name: string) => page.locator('.job', { hasText: name });

async function savedPageCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('ocr-jobs');
        open.onerror = () => resolve(-1);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('pages')) return resolve(0);
          const count = db.transaction('pages').objectStore('pages').count();
          count.onsuccess = () => {
            resolve(count.result);
            db.close();
          };
        };
      }),
  );
}

// --- Progress in the tab title ----------------------------------------------------------------

test('the tab title shows progress, then Done, until the visitor is back', async ({ page }) => {
  await page.goto('/');
  const pageTitle = await page.title();
  expect(pageTitle.startsWith(brand)).toBe(true);
  const titles = await recordTitles(page);
  await page.setInputFiles('#file', file('three.pdf', await pdfOf(page, 3)));
  await convert(page);

  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  await expect(page).toHaveTitle(`Done - ${brand}`);
  const seen = await titles();
  expect(seen[1]).toBe(`Starting - ${brand}`);
  expect(seen.some((title) => new RegExp(`^\\d+% - ${brand}$`).test(title))).toBe(true);
  // Never 100% before the file is done, and one file never says "file 1 of 1".
  expect(seen.some((title) => /^100%|file \d+ of/.test(title))).toBe(false);
  expect(seen.at(-1)).toBe(`Done - ${brand}`);

  await page.locator('body').click();
  await expect(page).toHaveTitle(pageTitle);
});

test('with several files the title says which one it is on', async ({ page }) => {
  await page.goto('/');
  const pageTitle = await page.title();
  const titles = await recordTitles(page);
  await page.setInputFiles('#file', [
    file('one.pdf', await pdfOf(page, 1)),
    file('two.pdf', await pdfOf(page, 1, { lines: ['Pack my box with five dozen liquor jugs.'] })),
  ]);
  await page.getByRole('button', { name: 'Convert all 2 files' }).click();
  await expect(page.locator('.job.done')).toHaveCount(2, { timeout: 120_000 });
  await expect(page).toHaveTitle(`Done - ${brand}`);
  const seen = await titles();
  expect(seen.some((title) => title.endsWith(` - file 1 of 2 - ${brand}`))).toBe(true);
  expect(seen.some((title) => title.endsWith(` - file 2 of 2 - ${brand}`))).toBe(true);
  await page.keyboard.press('Shift');
  await expect(page).toHaveTitle(pageTitle);
});

test('a queued file cancelled before its turn does not move the running one along', async ({ page }) => {
  await page.goto('/');
  const long = await pdfOf(page, 40);
  await page.setInputFiles('#file', [file('one.pdf', long), file('two.pdf', long)]);
  const titles = await recordTitles(page);
  await page.getByRole('button', { name: 'Convert all 2 files' }).click();
  await expect(page).toHaveTitle(new RegExp(` - file 1 of 2 - ${brand}$`), { timeout: 60_000 });
  await card(page, 'two.pdf').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card(page, 'two.pdf')).toHaveClass(/cancelled/);
  // One file left in this run: the title drops the count, and never claims a second file.
  await expect(page).toHaveTitle(new RegExp(`^(\\d+%|Starting|Saving) - ${brand}$`), { timeout: 60_000 });
  await card(page, 'one.pdf').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card(page, 'one.pdf')).toHaveClass(/cancelled/, { timeout: 30_000 });
  expect((await titles()).some((title) => title.includes('file 2 of'))).toBe(false);
});

// --- Cancel all -------------------------------------------------------------------------------

test('Cancel all stops the running file and the queued ones', async ({ page }) => {
  await page.goto('/');
  const pageTitle = await page.title();
  // Long enough that none can finish before the click lands, on a fast or a busy machine.
  const long = await pdfOf(page, 80);
  await page.setInputFiles('#file', [file('a.pdf', long), file('b.pdf', long), file('c.pdf', long)]);
  const cancelAll = page.getByRole('button', { name: 'Cancel all' });
  await expect(cancelAll).toBeHidden(); // nothing is converting yet
  await page.getByRole('button', { name: 'Convert all 3 files' }).click();
  await expect(card(page, 'a.pdf').locator('.job-status')).toContainText(/Page \d+ of 80|Starting|Getting/, {
    timeout: 60_000,
  });
  // Directly above the first card, as "Convert all files" sat above the files it converts.
  await expect(page.locator('#cancel-batch + .job')).toContainText('a.pdf');
  // By keyboard: Safari doesn't focus a button a mouse clicks, and focus is what is being checked.
  await cancelAll.focus();
  await page.keyboard.press('Enter');

  await expect(page.locator('.job.cancelled')).toHaveCount(3, { timeout: 30_000 });
  for (const status of await page.locator('.job-status').all()) await expect(status).toHaveText('Cancelled');
  await expect(page.getByRole('link', { name: /searchable pdf/i })).toHaveCount(0);
  await expect(cancelAll).toBeHidden();
  await expect(page).toHaveTitle(pageTitle); // every file was cancelled: nothing to report
  // The button had focus: the first card it cancelled has it now.
  await expect(card(page, 'a.pdf')).toBeFocused();
});

test('Cancel all comes and goes with two or more files, and leaves ready files alone', async ({ page }) => {
  await page.goto('/');
  const long = await pdfOf(page, 80);
  await page.setInputFiles('#file', [file('a.pdf', long), file('b.pdf', long), file('c.pdf', long)]);
  const cancelAll = page.getByRole('button', { name: 'Cancel all' });
  // Convert two of the three from their own cards; the third stays ready.
  await card(page, 'a.pdf')
    .getByRole('button', { name: /^Convert/ })
    .click();
  await expect(cancelAll).toBeHidden(); // one file converting: nothing "all" about it
  await card(page, 'b.pdf')
    .getByRole('button', { name: /^Convert/ })
    .click();
  await expect(cancelAll).toBeVisible();
  await expect(page.locator('#cancel-batch + .job')).toContainText('a.pdf');

  // Cancelling the queued one leaves a single file: the button goes.
  await card(page, 'b.pdf').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card(page, 'b.pdf')).toHaveClass(/cancelled/);
  await expect(cancelAll).toBeHidden();
  await card(page, 'a.pdf').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card(page, 'a.pdf')).toHaveClass(/cancelled/, { timeout: 30_000 });
  await expect(card(page, 'c.pdf')).toHaveClass(/ready/);
  await expect(card(page, 'c.pdf').getByRole('button', { name: 'Remove' })).toBeVisible();
});

// --- Unfinished work from earlier (ADR 47) ----------------------------------------------------

/** Convert a file and cancel it once at least one page is saved: progress is saved before it is reported. */
async function startAndCancel(page: Page, name: string, pdf: Uint8Array, pages: number): Promise<void> {
  await page.setInputFiles('#file', file(name, pdf));
  await card(page, name)
    .getByRole('button', { name: /^Convert/ })
    .click();
  await expect(card(page, name).locator('.job-status')).toContainText(
    new RegExp(`Page [1-9]\\d* of ${pages}`),
    {
      timeout: 90_000,
    },
  );
  await card(page, name).getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 15_000 });
  await expect(card(page, name)).toHaveClass(/cancelled/, { timeout: 30_000 });
}

test('lists files stopped part-way, and forgets them', async ({ page }) => {
  test.slow();
  await page.goto('/');
  const section = page.locator('#unfinished');
  await expect(section).toBeHidden();
  await startAndCancel(page, 'first.pdf', await pdfOf(page, 60), 60);
  await startAndCancel(
    page,
    'second.pdf',
    await pdfOf(page, 60, { lines: ['Pack my box with five dozen.'] }),
    60,
  );

  // Kept current: the files that just stopped are listed without a reload, newest first.
  await expect(section).toBeVisible();
  await expect(section.getByRole('heading', { name: 'Unfinished from earlier' })).toBeVisible();
  await expect(section).toContainText(
    'Drop the same file again, or the same images together, to continue where it stopped.',
  );
  await page.reload();
  const rows = section.locator('.unfinished-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(/second\.pdf - [1-9]\d* of 60 pages read/);
  await expect(rows.nth(1)).toContainText(/first\.pdf - [1-9]\d* of 60 pages read/);

  // Forget by keyboard: focus goes to the next row's button, then, with none left, to the file picker.
  await page.getByRole('button', { name: 'Forget second.pdf' }).focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Forget first.pdf' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(section).toBeHidden();
  await expect(page.locator('#file')).toBeFocused();
  await expect.poll(() => savedPageCount(page)).toBe(0); // deleted in the background: not before a reload

  await page.reload();
  await expect(page.locator('#langs-chosen')).toHaveText('English'); // the page has loaded and gone idle
  await expect(section).toBeHidden();
  await expect.poll(() => savedPageCount(page)).toBe(0);
});

test('a file converted after stopping leaves the list once its PDF is downloaded', async ({ page }) => {
  test.slow();
  await page.goto('/');
  const pdf = await pdfOf(page, 40);
  await startAndCancel(page, 'again.pdf', pdf, 40);
  const section = page.locator('#unfinished');
  await expect(section).toContainText(/again\.pdf - [1-9]\d* of 40 pages read/);

  // Dropped again, it converts from where it stopped; while it does, its row waits.
  await page.setInputFiles('#file', file('again.pdf', pdf));
  await page
    .locator('.job.ready', { hasText: 'again.pdf' })
    .getByRole('button', { name: /^Convert/ })
    .click();
  await expect(section).toBeHidden();
  const second = page.locator('.job.done', { hasText: 'again.pdf' });
  await expect(second).toBeVisible({ timeout: 240_000 });
  await expect(second.locator('.job-detail')).toContainText(/\d+ pages? restored from an earlier run/);
  // Its saved pages stay until the file is downloaded, but the finished card is right here: no row.
  await expect(section).toBeHidden();

  // Closing the tab without downloading leaves them (and a reminder) for the next visit.
  await page.reload();
  await expect(section).toContainText('again.pdf - all 40 pages read');
  await page.setInputFiles('#file', file('again.pdf', pdf));
  await page
    .locator('.job.ready')
    .getByRole('button', { name: /^Convert/ })
    .click();
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 240_000 });
  await expect(section).toBeHidden();
  await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  await expect.poll(() => savedPageCount(page)).toBe(0);
  await page.reload();
  await expect(page.locator('#langs-chosen')).toHaveText('English');
  await expect(section).toBeHidden();
});

// --- A language that may be wrong -------------------------------------------------------------

async function chooseLanguage(page: Page, search: string) {
  const dialog = page.getByRole('dialog', { name: 'Document languages' });
  await expect(dialog).toBeVisible();
  for (const box of await dialog.getByRole('checkbox', { checked: true }).all()) await box.uncheck();
  await dialog.getByRole('searchbox').fill(search);
  await dialog.getByRole('searchbox').press('Enter');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
}

test('a conversion with low confidence offers to change the language and convert again', async ({ page }) => {
  test.slow();
  await page.goto('/');
  await page.setInputFiles('#file', file('russian.pdf', await pdfOf(page, 2, RUSSIAN)));
  await convert(page);
  const done = page.locator('.job.done');
  await expect(done).toBeVisible({ timeout: 120_000 });
  const hint = done.locator('.job-hint');
  await expect(hint).toContainText(
    "Most pages read with low confidence. If the text isn't in English, change the language and convert again.",
  );
  await expect(hint.getByRole('button', { name: 'Convert again' })).toBeHidden(); // nothing to change to yet

  await hint.getByRole('button', { name: 'Change language' }).click();
  await chooseLanguage(page, 'russian');
  await expect(page.locator('#langs-chosen')).toHaveText('Russian');
  const again = hint.getByRole('button', { name: 'Convert again in Russian' });
  await expect(again).toBeVisible();
  await again.click();
  // The same file, as a new card; the old one stays.
  await expect(page.locator('.job')).toHaveCount(2);
  await expect(page.locator('.job.ready')).toContainText('russian.pdf');
  await expect(done).toBeVisible();
});

test('an English page read in English gets no language hint', async ({ page }) => {
  test.slow();
  await page.goto('/');
  await page.setInputFiles('#file', file('english.pdf', await pdfOf(page, 1)));
  await convert(page);
  await expect(page.locator('.job.done')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.job-hint')).toHaveCount(0);
});

test('a try with low confidence says so, and changing the language clears it', async ({ page }) => {
  test.slow();
  await page.goto('/');
  await page.setInputFiles('#file', file('russian.pdf', await pdfOf(page, 6, RUSSIAN)));
  await page.locator('.review .try').click(); // the first card's pages open on their own
  const status = page.locator('.sample-status');
  await expect(status).toContainText(/Tried pages .+ - average confidence/, { timeout: 120_000 });
  await expect(status).toContainText("If the text isn't in English, change the language");
  // The comparison opens by itself; its dialog sits over the status line.
  await page.getByRole('button', { name: 'Close' }).click();
  await status.getByRole('button', { name: 'Change language' }).click();
  await chooseLanguage(page, 'russian');
  await expect(status).toContainText('Settings changed - try again');
  await expect(status.getByRole('button')).toHaveCount(0);
});
