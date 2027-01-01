import { readFileSync } from 'node:fs';
// Before converting: a dropped file waits on a review card where pages to try are typed as ranges;
// trying them shows each page as scanned beside the searchable result (a real searchable PDF), and
// sends and saves nothing. After converting, the card shows a summary. ADR 0014, 0036.

import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { setOverlay } from './comparison';
import { type FixturePage, makeScannedPdf, OLD_FORM_TEXT, OLD_PAGE_TEXT } from './fixtures';
import { pdfWithAttachment, signedPdf } from '../packages/core/test/fixtures/encrypted/variants';

const STANDARD_FONTS = `${dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))}/standard_fonts/`;

const PAGES: FixturePage[] = [
  { lines: ['Cover page of the annual report.'] },
  { lines: ['The quick brown fox jumps over the lazy dog.'] },
  { lines: ['Pack my box with five dozen liquor jugs.'] },
  { lines: ['Sphinx of black quartz, judge my vow.'] },
  { lines: ['How vexingly quick daft zebras jump.'] },
  { lines: ['The five boxing wizards jump quickly.'] },
];

async function pageTexts(pdf: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS });
  const doc = await task.promise;
  const texts: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    texts.push(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
  }
  await task.destroy();
  return texts;
}

/** Every request the page makes to the usage counter. */
function captureEvents(page: Page): string[] {
  const events: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/event') events.push(request.postData() ?? '');
  });
  return events;
}

const drop = (page: Page, name: string, pdf: Uint8Array) =>
  page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) });

/**
 * Each start and end of a card's glow (its `fresh` class, ADR 41) from now on, in order, by the card's
 * file name. A start says whether the card was on screen then: above the lowest quarter of the window.
 * Noted in the page as it happens, because the glow lasts 1.6 s and a check made after others can come
 * too late: `toBeInViewport` waits for the browser to draw a frame, and WebKit on CI took 2 s over one.
 */
async function recordGlows(page: Page): Promise<(name: string) => Promise<string[]>> {
  type Glows = { name: string; what: string }[];
  await page.evaluate(() => {
    const glows: Glows = [];
    (window as unknown as { glows: Glows }).glows = glows;
    const glowing = new WeakSet<Element>();
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        if (!(target instanceof HTMLElement) || !target.matches('.job')) continue;
        const fresh = target.classList.contains('fresh');
        if (fresh === glowing.has(target)) continue; // another of its classes changed
        const name = target.querySelector('.job-name')?.textContent ?? '';
        if (fresh) {
          glowing.add(target);
          const { top, bottom } = target.getBoundingClientRect();
          const onScreen = bottom > 0 && top < innerHeight * 0.75;
          glows.push({ name, what: onScreen ? 'started on screen' : 'started off screen' });
        } else {
          glowing.delete(target);
          glows.push({ name, what: 'ended' });
        }
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  return (name) =>
    page.evaluate(
      (file) =>
        (window as unknown as { glows: Glows }).glows.flatMap((glow) =>
          glow.name === file ? [glow.what] : [],
        ),
      name,
    );
}

test('tries a few pages before converting, then summarises the whole file', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  await drop(page, 'report.pdf', await makeScannedPdf(page, PAGES));

  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 6 pages');
  // Pages to try are typed, as in a print dialog. Filled in: three pages spread through the file, not
  // the first (often a cover). No page is drawn until a try has finished (ADR 36).
  const pages = card.getByRole('textbox', { name: /^Which pages do you want to try/ });
  await expect(pages).toHaveValue('2, 4-5');
  await expect(card.locator('.range-hint')).toHaveText(/^3 pages - about \d+ sec$/);
  await expect(card.locator('img[src]')).toHaveCount(0);
  // A page the file doesn't have: said in words, and nothing to try.
  await pages.fill('2, 7');
  await expect(card.locator('.range-hint')).toHaveText('This file has 6 pages. Type numbers from 1 to 6.');
  await expect(card.getByRole('button', { name: 'Try pages' })).toBeDisabled();
  await pages.fill('2, 4');

  // Everything the page requests while trying pages: only its own files (engine, models).
  const requests: string[] = [];
  const onRequest = (request: { method(): string; url(): string }) =>
    requests.push(`${request.method()} ${request.url()}`);
  page.on('request', onRequest);
  await pages.press('Enter'); // the same as "Try 2 pages"
  // Once tried, the pages open side by side: as scanned, and as searchable with real text on top.
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible({ timeout: 120_000 });
  await expect(compare).toHaveAccessibleName('Page 2');
  page.off('request', onRequest);
  const origin = new URL(page.url()).origin;
  expect(requests.filter((r) => !r.startsWith(`GET ${origin}/`) && !r.includes(' blob:'))).toEqual([]);
  await expect(compare.getByRole('textbox', { name: 'Go to page, 1 to 6' })).toHaveValue('2');
  await expect(compare.locator('.compare-score')).toHaveText(/\d+% confidence/);
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  const layer = compare.locator('.compare-pane.result .textLayer');
  await expect(layer).toContainText('quick brown fox');
  await expect(layer).not.toContainText(OLD_PAGE_TEXT);
  // The original is as selectable as the file: here its old, wrong text layer, page and form (ADR 42).
  const original = compare.locator('.compare-pane.original');
  await expect(original.locator('.textLayer')).toContainText(OLD_PAGE_TEXT);
  await expect(original.locator('.textLayer')).toContainText(OLD_FORM_TEXT);
  await expect(original.locator('.endOfContent')).toHaveCount(1); // laid out
  await expect(original.locator('.compare-label')).toHaveText('Original');
  // Scaled to its own box: the old text is 14 pt on a 612 pt wide page (fixtures.ts).
  const sizes = await original.evaluate((pane) => {
    const box = pane.querySelector('.compare-page') as HTMLElement;
    const span = [...pane.querySelectorAll('.textLayer span:not(.markedContent)')].find((s) =>
      s.textContent?.includes('PageLayer'),
    );
    return {
      expected: (14 * box.clientWidth) / 612,
      actual: span ? parseFloat(getComputedStyle(span).fontSize) : 0,
    };
  });
  expect(sizes.actual).toBeCloseTo(sizes.expected, 0);
  // The text can be selected and copied from the page itself.
  const selected = await layer.evaluate((element) => {
    getSelection()?.selectAllChildren(element);
    const text = String(getSelection());
    getSelection()?.removeAllRanges();
    return text;
  });
  expect(selected.replace(/\s+/g, ' ')).toContain('quick brown fox');
  // A right-click opens the browser's menu only for selected text, to copy it (ADR 43).
  await page.evaluate(() =>
    addEventListener(
      'contextmenu',
      (e) => (document.documentElement.dataset.menu = String(!e.defaultPrevented)),
    ),
  );
  await original.locator('.textLayer span:not(.markedContent)').first().click({ button: 'right' });
  await expect(page.locator('html')).toHaveAttribute('data-menu', 'false');
  expect(await page.evaluate(() => String(getSelection()))).toBe(''); // nor a word selected (Safari)
  await layer.evaluate((element) => getSelection()?.selectAllChildren(element));
  await layer.locator('span:not(.markedContent)').first().click({ button: 'right' });
  await expect(page.locator('html')).toHaveAttribute('data-menu', 'true');
  expect(await page.evaluate(() => String(getSelection()))).toContain('quick brown fox');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  // "Show text" makes the hidden words visible where they sit, on both sides.
  await setOverlay(compare, 'Show text');
  await expect(layer.locator('span').first()).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await expect(original.locator('.textLayer span').first()).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  // A try is not the file: there is nothing to export yet, but both next steps are here (ADR 72).
  await expect(compare.getByRole('button', { name: /Export/ })).toHaveCount(0);
  await expect(compare.getByRole('button', { name: 'Convert all 6 pages' })).toBeVisible();
  // Next page by button and by arrow key; neither steps past the ends.
  await expect(compare.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 4');
  await expect(layer).toContainText('black quartz');
  await expect(compare.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await page.keyboard.press('ArrowLeft');
  await expect(compare).toHaveAccessibleName('Page 2');
  await page.keyboard.press('Escape');
  await expect(compare).toBeHidden();
  // From the keyboard (a click doesn't focus a button in WebKit), so focus has somewhere to return to.
  const compareButton = card.getByRole('button', { name: 'Compare pages' });
  await compareButton.focus();
  await page.keyboard.press('Enter');
  await expect(compare).toBeVisible();
  await compare.getByRole('button', { name: 'Close' }).click();
  await expect(compare).toBeHidden();
  await expect(compareButton).toBeFocused();

  // The card shows the tried pages as a converted file's are shown, under their own numbers (ADR 72).
  await expect(card.getByRole('link')).toHaveCount(0); // nothing to download yet
  const chart = card.getByRole('slider', { name: 'Confidence per page' });
  await expect(chart).toHaveAttribute('aria-valuemax', '2');
  await expect(chart).toHaveAttribute('aria-valuetext', /^Page 2: \d+% confidence/);
  const panel = card.locator('.page-panel');
  await expect(panel).toContainText('quick brown fox');
  await chart.press('ArrowRight');
  await expect(chart).toHaveAttribute('aria-valuetext', /^Page 4: \d+% confidence/);
  await expect(panel).toContainText('black quartz');
  await panel.getByRole('button', { name: 'Inspect page 4' }).click();
  await expect(compare).toHaveAccessibleName('Page 4');
  await page.keyboard.press('Escape');
  await expect(compare).toBeHidden();
  // Trying pages is not counted, and nothing is saved for resume.
  expect(events).toEqual([]);
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
  expect(databases).not.toContain('ocr-jobs');

  // Other pages, straight from the comparison: ones not tried yet are filled in, and the last try is
  // kept until these have a result.
  await expect(card.locator('.sample-status')).toHaveText(/^Tried pages 2, 4 - average confidence \d+%$/);
  await expect(pages).toBeHidden();
  await compareButton.click();
  await compare.getByRole('button', { name: 'Try different pages' }).click();
  await expect(compare).toBeHidden();
  await expect(card.getByRole('heading', { name: 'Which pages do you want to try next?' })).toBeVisible();
  await expect(card.locator('.range-help')).toContainText("You've tried pages 2, 4.");
  await expect(pages).toHaveValue('1, 3, 5');
  await expect(pages).toBeFocused();
  await expect(compareButton).toBeHidden();
  await card.getByRole('button', { name: 'Back to results' }).click();
  await expect(compareButton).toBeFocused();

  // A setting change makes the try out of date: its results go, with a note to try again.
  const reread = page.getByLabel('Re-read pages that already have real text');
  await reread.check();
  await expect(card.getByRole('button', { name: 'Compare pages' })).toHaveCount(0);
  await expect(card.locator('.page-panel')).toHaveCount(0);
  await expect(card.locator('.sample-status')).toContainText('Settings changed');
  await expect(pages).toHaveValue('2, 4'); // the same pages, to see the difference
  await reread.uncheck();

  await card.getByRole('button', { name: 'Convert all 6 pages' }).click();
  await expect(page.locator('.job.done')).toContainText('Done - 6 pages', { timeout: 120_000 });
  await expect.poll(() => events.length).toBe(1); // the conversion itself, once

  const summary = card.locator('.summary');
  await expect(summary.locator('.stat').filter({ hasText: /^Pages/ })).toContainText('6 read');
  await expect(summary.locator('.stat').filter({ hasText: /^Size/ })).toContainText(/vs \d+ KB original/);
  await summary.getByText('Details').click();
  await expect(summary.locator('.meter')).toHaveCount(2);
  await expect(summary.locator('.bar')).toHaveCount(6);
  await summary.locator('.chart').focus();
  await page.keyboard.press('Home');
  await expect(summary.locator('.readout')).toHaveText(/^Page 1: \d+% confidence$/);
  const words = await summary.locator('.totals div').filter({ hasText: 'Words' }).locator('dd').textContent();
  expect(Number(words?.replace(/,/g, ''))).toBeGreaterThan(20);
});

test('a file of five pages or fewer is only converted: there is nothing to try first (ADR 64)', async ({
  page,
}) => {
  await page.goto('/');
  await drop(page, 'short.pdf', await makeScannedPdf(page, PAGES.slice(0, 5)));
  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 5 pages');
  await expect(card.getByRole('button', { name: 'Convert all 5 pages' })).toBeVisible();
  await expect(card.locator('.review')).toHaveCount(0);
  await expect(card.locator('.preview')).toBeHidden();
  await expect(card.locator('.job-detail')).toBeHidden();
  await expect(card.getByRole('button', { name: 'Remove' })).toBeVisible();
});

test('an encrypted PDF is reported before anything is converted', async ({ page }) => {
  await page.goto('/');
  const doc = await PDFDocument.create();
  doc.addPage();
  // An /Encrypt dictionary the empty user password doesn't open (here it has no /U) is refused.
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 }),
  );
  await drop(page, 'locked.pdf', await doc.save({ useObjectStreams: false }));
  await expect(page.locator('.job.error')).toContainText("encrypted in a way that can't be opened here");
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a PDF locked with a certificate is not opened, and no password is asked for', async ({ page }) => {
  await page.goto('/');
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.context.trailerInfo.Encrypt = doc.context.register(
    doc.context.obj({ Filter: 'Adobe.PubSec', SubFilter: 'adbe.pkcs7.s5', V: 4, Length: 128 }),
  );
  await drop(page, 'certificate.pdf', await doc.save({ useObjectStreams: false }));
  await expect(page.locator('.job.error')).toContainText("encrypted in a way that can't be opened here");
  await expect(page.locator('.unlock')).toHaveCount(0);
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

const encrypted = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../packages/core/test/fixtures/encrypted/${name}.pdf`, import.meta.url)),
  );

// A PDF that needs a password asks for it in its card, and opens with it in this tab only (ADR 53).
test('a PDF that needs a password asks for it, says when it is wrong, and opens with it', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(`${request.url()} ${request.postData() ?? ''}`));
  await page.goto('/');
  await drop(page, 'statement.pdf', encrypted('user-aes-128'));

  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Needs a password');
  await expect(card).toHaveClass(/locked/);
  await expect(card.locator('.convert')).toBeHidden();
  await expect(card.locator('.preview')).toBeHidden();
  await expect(card.locator('.job-icon .lock')).toBeVisible();
  // Named for its file, as several cards may ask at once.
  const field = card.getByLabel('Password for statement.pdf');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAccessibleDescription('Stays in this tab. Never saved or sent.');

  // A wrong password is said under the field, which keeps it, selected, to type again.
  await field.fill('wrong');
  await field.press('Enter');
  const wrong = "That password doesn't open this PDF. Check it and try again.";
  await expect(field).toHaveAccessibleDescription(wrong);
  await expect(card.locator('.job-status')).toHaveText('Needs a password');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toBeFocused();

  // Show lets the password be checked as typed, and typing goes on in the field.
  await card.getByRole('button', { name: 'Show password' }).click();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toBeFocused();
  await card.getByRole('button', { name: 'Hide password' }).click();
  await expect(field).toHaveAttribute('type', 'password');

  await field.fill('user');
  await expect(field).toHaveAccessibleDescription('Stays in this tab. Never saved or sent.');
  // From the keyboard: Open keeps focus while the password is checked (it isn't disabled), and focus
  // moves on to Convert once the file opens. (WebKit doesn't focus a button that is clicked.)
  const open = card.getByRole('button', { name: 'Open statement.pdf' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(card.locator('.job-status')).toHaveText('Ready - 1 page');
  await expect(card.locator('.convert')).toBeFocused();
  await expect(card).not.toHaveClass(/locked/);
  await expect(card.locator('.unlock')).toHaveCount(0);
  await expect(card.locator('.convert')).toBeVisible();
  await expect(card.locator('.preview')).toBeHidden(); // one page: nothing to try first (ADR 64)
  // The password never left the page.
  expect(requests.filter((r) => /wrong|user\b/.test(r.split(' ').slice(1).join(' ')))).toEqual([]);
});

test('a PDF whose need for a password shows only when converting asks for it then', async ({ page }) => {
  await page.goto('/');
  // All need a password; only the first is opened when they are added.
  await page.setInputFiles(
    '#file',
    ['user-aes-128', 'user-rc4-128', 'user-aes-256'].map((name, i) => ({
      name: `${['first', 'second', 'third'][i]}.pdf`,
      mimeType: 'application/pdf',
      buffer: Buffer.from(encrypted(name)),
    })),
  );
  const [first, second, third] = [0, 1, 2].map((i) => page.locator('.job').nth(i)) as [
    Locator,
    Locator,
    Locator,
  ];
  await expect(first.locator('.job-status')).toHaveText('Needs a password');
  await expect(second.locator('.job-status')).toHaveText('Ready');
  await expect(third.locator('.job-status')).toHaveText('Ready');

  // Converting reaches it: it asks then, without failing, and the tab says nothing finished.
  await third.locator('.convert').click();
  await expect(third.locator('.job-status')).toHaveText('Needs a password');
  await expect(third.locator('.convert')).toBeHidden();
  await expect(third).not.toHaveClass(/error/);
  // The tab says so, for a visitor looking elsewhere.
  await expect(page).toHaveTitle(/^Needs a password - /);
  // Remove drops a card that is asking.
  await third.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.job')).toHaveCount(2);

  await second.locator('.convert').click();
  await expect(second.locator('.job-status')).toHaveText('Needs a password');
  await second.getByLabel('Password for second.pdf').fill('owner'); // the owner password opens it too
  await second.getByLabel('Password for second.pdf').press('Enter');
  await expect(second.locator('.job-status')).toHaveText('Ready - 1 page');

  // Opened last, the first file still comes first: Convert all sits above it.
  await first.getByLabel('Password for first.pdf').fill('user');
  await first.getByLabel('Password for first.pdf').press('Enter');
  await expect(first.locator('.job-status')).toHaveText('Ready - 1 page');
  await expect(page.locator('#batch')).toHaveText('Convert all 2 files');
  await expect(page.locator('#batch + .job .job-name')).toHaveText('first.pdf');
});

test('a PDF whose owner forbids changes is reported before anything is converted', async ({ page }) => {
  await page.goto('/');
  const locked = readFileSync(
    new URL('../packages/core/test/fixtures/encrypted/no-modify.pdf', import.meta.url),
  );
  await drop(page, 'no-changes.pdf', new Uint8Array(locked));
  await expect(page.locator('.job.error')).toContainText("owner doesn't allow changing it");
  await expect(page.locator('.job .convert')).toHaveCount(0);
  await expect(page.locator('.unprotect')).toHaveCount(0); // nor without its protection (ADR 82)
});

test('a PDF opened with its password downloads without it, with no conversion (ADR 82)', async ({ page }) => {
  const events = captureEvents(page);
  await page.goto('/');
  // From here on, whatever the page sends rather than fetches.
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' || request.postData()) sent.push(`${request.method()} ${request.url()}`);
  });
  await drop(page, 'statement.pdf', encrypted('user-no-changes'));
  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Needs a password');
  await expect(card.locator('.unprotect')).toHaveCount(0); // not before the password has opened it
  await card.getByLabel('Password for statement.pdf').fill('user');
  await card.getByLabel('Password for statement.pdf').press('Enter');

  const offer = card.getByRole('group', { name: 'Password of statement.pdf' });
  await expect(offer).not.toContainText('digitally signed');
  const button = offer.getByRole('button', { name: 'Download without password' });
  // What it means is read with the button, and it comes after the card's main one.
  await expect(button).toHaveAccessibleDescription(
    /Anyone who has the copy can open, print, copy and change it\./,
  );
  await expect(card.locator('.convert')).toBeFocused();
  // Its place in the card, read at one moment: the page itself may still be scrolling to the card (ADR 41).
  const top = () =>
    card.evaluate(
      (el) =>
        (el.querySelector('.convert') as HTMLElement).getBoundingClientRect().top -
        el.getBoundingClientRect().top,
    );
  const convertAt = await top();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe('statement-no-password.pdf');
  await expect(offer.getByRole('status')).toHaveText('Downloaded statement-no-password.pdf.');
  await expect(button).toBeVisible();
  expect(await top()).toBeCloseTo(convertAt, 1); // what it says moves nothing above it
  const pdf = new Uint8Array(await readFile(await download.path()));
  expect(new TextDecoder('latin1').decode(pdf)).not.toContain('/Encrypt');
  expect(await pageTexts(pdf)).toEqual(['Protected']);
  // Nothing was converted or counted, and the card is as ready as before.
  await expect(card.locator('.job-status')).toHaveText('Ready - 1 page');
  await expect(card.locator('.convert')).toBeVisible();
  expect(events).toEqual([]);
  expect(sent).toEqual([]); // nor was the file, its name or its password sent anywhere
});

/** Add a file that needs the password "user", open it, and return what its card then offers. */
async function openProtected(page: Page, name: string, pdf: Uint8Array): Promise<Locator> {
  await page.goto('/');
  await drop(page, name, pdf);
  await page.getByLabel(`Password for ${name}`).fill('user');
  await page.getByLabel(`Password for ${name}`).press('Enter');
  return page.getByRole('group', { name: `Password of ${name}` });
}

test('says that a signed PDF loses its valid signature without its password (ADR 82)', async ({ page }) => {
  const offer = await openProtected(page, 'signed.pdf', await signedPdf());
  await expect(offer.getByRole('button')).toHaveAccessibleDescription(
    /This PDF is digitally signed: a new copy won't have a valid signature\.$/,
  );
});

test('refuses to remove a password that attached files need, and says so as an error (ADR 82)', async ({
  page,
}) => {
  let downloads = 0;
  page.on('download', () => downloads++);
  const offer = await openProtected(page, 'attached.pdf', await pdfWithAttachment('A note.', true));
  await offer.getByRole('button', { name: 'Download without password' }).click();
  const said = offer.getByRole('status');
  await expect(said).toContainText('attached files are locked separately');
  await expect(said).toHaveClass(/error/);
  expect(downloads).toBe(0);
  await expect(page.locator('.job .convert')).toBeVisible(); // it still converts, with its password
});

test('a long file name stays inside the card on a phone (ADR 82)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const name = 'statement_account_0000111122223333_2026_12_december_final.pdf';
  const offer = await openProtected(page, name, encrypted('user-aes-256'));
  await offer.getByRole('button', { name: 'Download without password' }).click();
  const said = offer.getByRole('status');
  await expect(said).toContainText('Downloaded statement_account');
  const [text, block] = [await said.boundingBox(), await offer.boundingBox()];
  expect(text!.x + text!.width).toBeLessThanOrEqual(block!.x + block!.width + 0.5);
});

test('a protected PDF that opens without a password offers no way to lift its limits (ADR 82)', async ({
  page,
}) => {
  await page.goto('/');
  await drop(page, 'open-to-all.pdf', encrypted('aes-256'));
  await expect(page.locator('.job-status')).toHaveText('Ready - 1 page');
  await expect(page.locator('.unprotect')).toHaveCount(0);
});

test('a PDF without a password offers nothing about one (ADR 82)', async ({ page }) => {
  await page.goto('/');
  await drop(page, 'plain.pdf', await makeScannedPdf(page, PAGES.slice(0, 1)));
  await expect(page.locator('.job-status')).toHaveText('Ready - 1 page');
  await expect(page.locator('.unprotect')).toHaveCount(0);
});

test('a PDF without pages is reported when dropped', async ({ page }) => {
  await page.goto('/');
  // pdf-lib would add a blank page on save; pdf.js reports 1 page for such a file anyway.
  await drop(page, 'empty.pdf', await (await PDFDocument.create()).save({ addDefaultPage: false }));
  await expect(page.locator('.job.error')).toContainText('no pages');
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a damaged PDF is reported in plain words', async ({ page }) => {
  await page.goto('/');
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdf = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  // Cut off before the cross-reference table and trailer (QA file f04). pdf-lib reads what is left;
  // pdf.js refuses it with "Invalid PDF structure."
  await drop(page, 'damaged.pdf', Buffer.from(pdf.slice(0, pdf.lastIndexOf('\nxref\n') + 1), 'latin1'));
  const card = page.locator('.job.error');
  await expect(card).toContainText("This PDF can't be read");
  await expect(card).not.toContainText(/invalid|structure|parse|offset/i);
  await expect(page.locator('.job .convert')).toHaveCount(0);
});

test('a damaged page list: every page viewers show is converted, each with its own text', async ({
  page,
}) => {
  await page.goto('/');
  // Page 2 lacks /Type /Page (pdf-lib alone skips it) and page 1's object is listed again as page 3
  // (one object, so one text layer). ADR 20.
  const doc = await PDFDocument.load(
    await makeScannedPdf(page, [PAGES[1] as FixturePage, PAGES[2] as FixturePage]),
  );
  const [first, second] = doc.getPages();
  if (!first || !second) throw new Error('fixture failed');
  second.node.delete(PDFName.of('Type'));
  doc.catalog.Pages().set(PDFName.of('Kids'), doc.context.obj([first.ref, second.ref, first.ref]));
  doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(3));
  await drop(page, 'damaged.pdf', await doc.save({ useObjectStreams: false, addDefaultPage: false }));

  const card = page.locator('.job');
  await expect(card.locator('.job-status')).toHaveText('Ready - 3 pages');
  await card.getByRole('button', { name: 'Convert all 3 pages' }).click();
  await expect(page.locator('.job.done')).toContainText('Done - 3 pages', { timeout: 120_000 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  const after = await pageTexts(new Uint8Array(await readFile(await download.path())));
  expect(after).toHaveLength(3);
  expect(after.join(' ')).not.toContain(OLD_PAGE_TEXT);
  expect(after[0]).toContain('quick brown fox');
  expect(after[0]?.match(/quick brown fox/g)).toHaveLength(1);
  expect(after[1]).toContain('five dozen liquor jugs');
  expect(after[1]).not.toContain('quick brown fox');
  expect(after[2]).toBe(after[0]);
});

test('several files wait together: one preview at a time, and convert them all at once', async ({ page }) => {
  await page.goto('/');
  const long = await makeScannedPdf(page, PAGES);
  const short = await makeScannedPdf(page, [PAGES[2] as FixturePage, PAGES[3] as FixturePage]);
  await page.setInputFiles('#file', [
    { name: 'long.pdf', mimeType: 'application/pdf', buffer: Buffer.from(long) },
    { name: 'short.pdf', mimeType: 'application/pdf', buffer: Buffer.from(short) },
  ]);
  const [first, second] = [page.locator('.job').nth(0), page.locator('.job').nth(1)];
  const pagesToTry = { name: /^Which pages do you want to try/ };
  await expect(first.getByRole('textbox', pagesToTry)).toHaveValue('2, 4-5'); // the first file opens straight away
  await expect(second.getByRole('textbox', pagesToTry)).toHaveCount(0);

  // The second's length isn't known until it is opened. Asked for, its pages show though it is short.
  await second.getByRole('button', { name: 'Try pages' }).click();
  await expect(second.getByRole('textbox', pagesToTry)).toHaveValue('1-2');
  await expect(first.getByRole('textbox', pagesToTry)).toHaveCount(0); // its preview closed
  await expect(first.getByRole('button', { name: 'Try pages' })).toBeVisible();
  // Back to the first: the second, now known to be short, no longer offers a try (ADR 64).
  await first.getByRole('button', { name: 'Try pages' }).click();
  await expect(first.getByRole('textbox', pagesToTry)).toHaveValue('2, 4-5');
  await expect(second.getByRole('button', { name: 'Convert all 2 pages' })).toBeVisible();
  await expect(second.locator('.preview')).toBeHidden();

  await page.getByRole('button', { name: 'Convert all 2 files' }).click();
  await expect(page.locator('#batch')).toBeHidden();
  await expect(page.locator('.job.done')).toHaveCount(2, { timeout: 120_000 });
});

test('added files are brought into view beside "Convert all", glow once and are announced (ADR 41)', async ({
  page,
}) => {
  await page.goto('/');
  const card = (name: string) => page.locator('.job', { hasText: name });
  const note = page.locator('#added-note');
  // Even a first file's card starts below the drop zone, past the bottom of a laptop's window.
  await drop(page, 'first.pdf', await makeScannedPdf(page, [PAGES[1] as FixturePage]));
  // All of it, once its pages are open: the page below was too short to bring it up before.
  const convertFirst = card('first.pdf').getByRole('button', { name: 'Convert 1 page' });
  await expect(convertFirst).toBeInViewport({ ratio: 1 });
  await expect(note).toHaveText('Added first.pdf.');
  await convertFirst.click();
  await expect(card('first.pdf')).toHaveClass(/\bdone\b/, { timeout: 120_000 });

  // Back at the drop zone, two more: they join the end of the list, under the finished card.
  await page.evaluate(() => window.scrollTo(0, 0));
  const pdf = Buffer.from(await makeScannedPdf(page, [PAGES[2] as FixturePage]));
  const glows = await recordGlows(page);
  await page.setInputFiles('#file', [
    { name: 'second.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'third.pdf', mimeType: 'application/pdf', buffer: pdf },
  ]);
  const batch = page.locator('#batch');
  await expect(batch).toBeInViewport();
  await expect(card('second.pdf')).toBeInViewport();
  // "Convert all" sits with the files it converts, not above the finished one.
  await expect(page.locator('#batch + .job')).toHaveText(/second\.pdf/);
  // It glows once: the glow starts with the card on screen, then ends. (Within 10 s, as the two checks
  // of its class this replaces had between them.)
  await expect.poll(() => glows('second.pdf'), { timeout: 10_000 }).toEqual(['started on screen', 'ended']);
  await expect(note).toHaveText('Added 2 files.');
});

test('with reduced motion, the page jumps to an added file instead of gliding', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const pdf = Buffer.from(await makeScannedPdf(page, [PAGES[1] as FixturePage])).toString('base64');
  // Dropped from inside the page, to read where it is the moment the drop has been handled.
  const scrolled = await page.evaluate((base64) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    data.items.add(new File([bytes], 'still.pdf', { type: 'application/pdf' }));
    const drop = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
    document.getElementById('drop')?.dispatchEvent(drop);
    return window.scrollY;
  }, pdf);
  expect(scrolled).toBeGreaterThan(0);
  await expect(page.locator('.job')).toBeInViewport();
});

test('a file can be dropped anywhere on the page, but not behind a dialog (ADR 61)', async ({ page }) => {
  await page.goto('/');
  const pdf = Buffer.from(await makeScannedPdf(page, [PAGES[1] as FixturePage])).toString('base64');
  const drag = (type: 'dragover' | 'drop') =>
    page.evaluate(
      ([base64, type]) => {
        const data = new DataTransfer();
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        data.items.add(new File([bytes], 'anywhere.pdf', { type: 'application/pdf' }));
        const event = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true });
        document.querySelector('h1')?.dispatchEvent(event);
      },
      [pdf, type] as const,
    );
  const frame = page.locator('.drop-frame');

  await page.locator('#langs-change').click();
  await expect(page.locator('#langs-dialog')).toBeVisible();
  await drag('dragover');
  await expect(frame).toBeHidden();
  await drag('drop');
  await expect(page.locator('.job')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#langs-dialog')).toBeHidden();

  await drag('dragover');
  await expect(frame).toBeVisible();
  await drag('drop');
  await expect(frame).toBeHidden();
  await expect(page.locator('.job')).toHaveCount(1);
});

test('with a mouse, the drop zone says files can be dropped anywhere (ADR 61)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Drop PDFs or images anywhere').last()).toBeVisible();
  await expect(page.locator('#file')).toHaveAccessibleDescription(
    'or click here to choose. Images added together make one PDF.',
  );
  await expect(page.getByText('Choose PDFs or images')).toBeHidden();
});

test('the example is below the first screen, and gone once a file is added (ADR 79)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const example = page.getByRole('region', { name: 'The same page, with text you can use' });
  await expect(example).toBeVisible();
  await expect(example).not.toBeInViewport();
  await page.setInputFiles('#file', {
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await makeScannedPdf(page, [{ lines: ['One line.'] }])),
  });
  await expect(page.locator('.job')).toBeVisible();
  await expect(example).toBeHidden();
});

test.describe('on a phone', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium emulates a touch screen here');
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the button is whole on the first screen of a small phone (ADR 61)', async ({ page }) => {
    // What the browser's bars leave of an iPhone SE, a small Android phone and an iPhone.
    for (const size of [
      { width: 375, height: 553 },
      { width: 360, height: 560 },
      { width: 390, height: 664 },
    ]) {
      await page.setViewportSize(size);
      await page.goto('/');
      await expect(page.getByText('Choose PDFs or images')).toBeInViewport({ ratio: 1 });
    }
  });

  test('the drop zone says to choose files, not to drop them (ADR 61)', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Choose PDFs or images')).toBeVisible();
    await expect(page.locator('#file')).toHaveAccessibleDescription('Images added together make one PDF.');
    // The whole language row opens the list.
    await page.locator('.langs-row').tap({ position: { x: 60, y: 30 } });
    await expect(page.getByRole('dialog', { name: 'Document languages' })).toBeVisible();
    await expect(page.locator('.drop .for-mouse').first()).toBeHidden();
  });
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`the page ${reducedMotion === 'reduce' ? 'does not glide' : 'glides'} to make room for a file, reduced motion: ${reducedMotion} (ADR 61)`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    // Note what the page itself animates, and which properties.
    await page.evaluate(() => {
      const glides: string[] = [];
      Object.assign(window, { glides });
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const properties = Object.keys((frames as Keyframe[])[0] ?? {}).join();
        glides.push(`${this.classList[0]}: ${properties}`);
        return animate.call(this, frames, options);
      };
    });
    const glides = () => page.evaluate(() => (window as unknown as { glides: string[] }).glides);
    const pdf = Buffer.from(await makeScannedPdf(page, [PAGES[1] as FixturePage]));
    await page.setInputFiles('#file', { name: 'glide.pdf', mimeType: 'application/pdf', buffer: pdf });
    await expect(page.locator('.job')).toBeInViewport();
    if (reducedMotion === 'reduce') {
      expect(await glides()).toEqual([]);
    } else {
      await expect.poll(glides).toEqual(expect.arrayContaining(['facts: transform', 'jobs: transform']));
    }
  });
}

test('an original page without any text has nothing to select beside its searchable copy (ADR 42)', async ({
  page,
}) => {
  await page.goto('/');
  const clean = { ...(PAGES[1] as FixturePage), imageOnly: true };
  const six = Array.from({ length: 6 }, () => clean);
  await drop(page, 'clean-scan.pdf', await makeScannedPdf(page, six));
  const card = page.locator('.job');
  await card.getByRole('textbox', { name: /^Which pages do you want to try/ }).fill('1');
  await card.getByRole('button', { name: 'Try 1 page' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible({ timeout: 120_000 });
  const original = compare.locator('.compare-pane.original');
  await expect(original.locator('.textLayer span')).toHaveCount(0);
  const result = compare.locator('.compare-pane.result');
  await expect(result.locator('.textLayer')).toContainText('quick brown fox');
  // "Show text" fades only the side with text to read; the scan without any stays in view.
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  await setOverlay(compare, 'Show text');
  await expect(result.locator('.compare-image')).toHaveCSS('opacity', '0.15');
  await expect(original.locator('.compare-image')).toHaveCSS('opacity', '1');
});

test('a one-page try opens its comparison with focus on Close, as there is no page to move to', async ({
  page,
}) => {
  await page.goto('/');
  await drop(page, 'single.pdf', await makeScannedPdf(page, PAGES));
  const card = page.locator('.job');
  await card.getByRole('textbox', { name: /^Which pages do you want to try/ }).fill('2');
  await card.getByRole('button', { name: 'Try 1 page' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible({ timeout: 120_000 });
  await expect(compare.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await expect(compare.getByRole('button', { name: 'Close' })).toBeFocused();
});

test('a waiting file can be removed', async ({ page }) => {
  await page.goto('/');
  await drop(page, 'unwanted.pdf', await makeScannedPdf(page, [PAGES[1] as FixturePage]));
  await expect(page.getByRole('button', { name: 'Convert 1 page' })).toBeVisible();
  // From the keyboard: focus is on Remove, and must not be lost when its card goes. (A mouse click
  // doesn't focus a button in WebKit, so there is no focus to keep there.)
  await page.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.job')).toHaveCount(0);
  await expect(page.locator('#file')).toBeFocused();
});
