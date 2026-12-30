// After converting: compare a finished file's pages side by side (ADR 44), and download or save a
// batch of finished files in one go (ADR 45).

import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { type FixturePage, makeScannedPdf, OLD_PAGE_TEXT } from './fixtures';

const FOX: FixturePage = { lines: ['The quick brown fox jumps over the lazy dog.'] };
const JUGS: FixturePage = { lines: ['Pack my box with five dozen liquor jugs.'] };
const QUARTZ: FixturePage = { lines: ['Sphinx of black quartz, judge my vow.'] };

const pdfFile = (name: string, pdf: Uint8Array) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(pdf),
});

test('a finished file opens beside its original, page by page, and lets go when closed (ADR 44)', async ({
  page,
}) => {
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });

  // Nothing is low or unread, so the button offers the whole file. It sits beside the downloads.
  const open = card.getByRole('button', { name: 'Compare pages' });
  await expect(open).toBeVisible();
  await expect(card.locator('.actions .btn')).toHaveText([
    /Searchable PDF/,
    /Text file/,
    /Copy text/,
    /Compare pages/,
  ]);
  await expect(card.getByRole('dialog')).toHaveCount(0); // nothing opened until asked

  // From the keyboard (a click doesn't focus a button in WebKit), so focus has somewhere to return to.
  await open.focus();
  await page.keyboard.press('Enter');
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible();
  await expect(compare).toHaveAccessibleName('Page 1');
  await expect(compare.locator('.compare-position')).toHaveText('1 of 2');
  await expect(compare.locator('.compare-score')).toHaveText(/\d+% confidence/);
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  // The searchable side has the words read; the original, its old wrong layer (ADR 42).
  const result = compare.locator('.compare-pane.result .textLayer');
  await expect(result).toContainText('quick brown fox');
  await expect(result).not.toContainText(OLD_PAGE_TEXT);
  await expect(compare.locator('.compare-pane.original .textLayer')).toContainText(OLD_PAGE_TEXT);
  await expect(compare.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(result).toContainText('five dozen liquor jugs');
  await expect(compare.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await page.keyboard.press('ArrowLeft');
  await expect(compare).toHaveAccessibleName('Page 1');

  // Esc closes it, focus returns to the button, and the dialog and its page images are gone.
  const images = await compare
    .locator('.compare-image')
    .evaluateAll((all) => all.map((i) => (i as HTMLImageElement).src));
  expect(images.every((src) => src.startsWith('blob:'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(compare).toHaveCount(0);
  await expect(open).toBeFocused();
  // fetch, not an <img>: Firefox's image cache still shows a revoked URL it has drawn before.
  const loads = await page.evaluate(
    (urls) =>
      Promise.all(
        urls.map((url) =>
          fetch(url).then(
            () => true,
            () => false,
          ),
        ),
      ),
    images,
  );
  expect(loads).toEqual([false, false]); // revoked

  // One file's pages at a time: a waiting file's preview, opened beside it, closes when this one opens.
  const six = Array.from({ length: 6 }, () => QUARTZ); // long enough to offer trying some (ADR 64)
  await page.setInputFiles('#file', pdfFile('next.pdf', await makeScannedPdf(page, six)));
  const waiting = page.locator('.job').nth(1);
  await expect(waiting.getByRole('textbox', { name: 'Pages to try' })).toBeVisible();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('dialog')).toBeVisible();
  await expect(waiting.getByRole('textbox', { name: 'Pages to try' })).toHaveCount(0);
  await expect(waiting.getByRole('button', { name: 'Try pages' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card.getByRole('dialog')).toHaveCount(0);

  // If the pages can't be opened, the card says so and the downloads are untouched.
  await page.evaluate(() => {
    File.prototype.arrayBuffer = () => Promise.reject(new Error('unreadable'));
  });
  await open.focus();
  await page.keyboard.press('Enter');
  const note = card.locator('.action-note');
  await expect(note).toHaveText("Couldn't open the pages to compare. The files are still ready to download.");
  await expect(open).toHaveText('Compare pages');
  await expect(open).not.toHaveAttribute('aria-busy');
  await expect(card.getByRole('link', { name: /searchable pdf/i })).toBeVisible();
});

test('on a phone one side shows at a time, the searchable one first (ADR 66)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 }); // narrow, where a caption wraps first
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  const open = card.getByRole('button', { name: 'Compare pages' });
  await open.click();
  const compare = card.getByRole('dialog');
  const original = compare.locator('.compare-pane.original .compare-page');
  const result = compare.locator('.compare-pane.result .compare-page');
  const showResult = compare.getByRole('radio', { name: 'Searchable' });
  const showOriginal = compare.getByRole('radio', { name: 'Original' });

  await expect(showResult).toBeChecked();
  await expect(result).toBeVisible();
  await expect(original).toBeHidden();
  await expect(result.locator('.textLayer')).toContainText('quick brown fox');
  // The words read are tinted: the two pages look the same otherwise.
  await expect(result.locator('.textLayer span').first()).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );

  // Switching puts the other page in the same place, and moving to another page keeps the choice.
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  // The sheet has slid in: until then nothing is where it will be.
  await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));
  const before = await result.boundingBox();
  await showOriginal.check();
  await expect(original).toBeVisible();
  await expect(result).toBeHidden();
  expect(await original.boundingBox()).toEqual(before);
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(original).toBeVisible();

  // On the switch the arrow keys choose the side, not the page.
  await showOriginal.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(showResult).toBeChecked();
  await expect(compare).toHaveAccessibleName('Page 2');

  // Finding a word only the other side has shows that side: the old layer reads both pages alike, so
  // from page 2 the result's own word is on page 1.
  await showOriginal.check();
  await compare.getByRole('searchbox').fill('quick brown');
  await compare.getByRole('button', { name: 'Previous page with a match' }).click();
  await expect(compare).toHaveAccessibleName('Page 1');
  await expect(result).toBeVisible();

  // So does typing one, on the page shown.
  await compare.getByRole('searchbox').fill('');
  await showOriginal.check();
  await compare.getByRole('searchbox').fill('quick brown');
  await expect(result).toBeVisible();
  await expect(showResult).toBeChecked();

  // Side by side there is nothing to choose.
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(showResult).toBeHidden();
  await expect(original).toBeVisible();
  await expect(result).toBeVisible();
  await expect(result.locator('.textLayer span').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('trying to select on an original that is only an image says why nothing happens (ADR 42)', async ({
  page,
}) => {
  await page.goto('/');
  const pdf = await makeScannedPdf(page, [{ ...FOX, imageOnly: true }, JUGS]);
  await page.setInputFiles('#file', pdfFile('mixed.pdf', pdf));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  const original = compare.locator('.compare-pane.original');
  const result = compare.locator('.compare-pane.result');
  const hint = original.locator('.compare-hint');
  await expect(original.locator('figcaption')).toHaveText('Original - no text to select');
  await expect(hint).toBeHidden();
  // Asked once, not until it is true: the note goes by itself, so waiting would hide one shown wrongly.
  const shown = () => hint.evaluate((el) => el.classList.contains('shown'));

  // Not on the searchable side, where the text can be selected.
  await expect(result.locator('.textLayer')).toContainText('quick brown fox');
  await result.locator('.compare-page').click();
  expect(await shown()).toBe(false);

  await original.locator('.compare-page').click();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('This page is only an image, so there is no text to select here.');
  await expect(hint).toBeHidden({ timeout: 10_000 }); // it goes by itself

  // A finger that starts to scroll (the browser cancels its pointer) doesn't bring it; one that rests does.
  const touch = { pointerType: 'touch', button: 0 };
  const box = original.locator('.compare-page');
  await box.dispatchEvent('pointerdown', touch);
  await box.dispatchEvent('pointercancel', touch);
  await page.waitForTimeout(800);
  expect(await shown()).toBe(false);
  await box.dispatchEvent('pointerdown', touch);
  await expect(hint).toBeVisible();
  await box.dispatchEvent('pointerup', touch);
  expect(await shown()).toBe(true); // it stays to be read

  // A page with text of its own, even a wrong old layer, has something to select.
  await original.locator('.compare-page').click();
  await expect(hint).toBeVisible();
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  expect(await shown()).toBe(false);
  await expect(original.locator('.textLayer')).toContainText(OLD_PAGE_TEXT);
  await expect(original.locator('figcaption')).toHaveText('Original');
  await original.locator('.compare-page').click();
  expect(await shown()).toBe(false);
});

test('a finished card shows a page of its chart, opens it, and copies the text (ADR 59)', async ({
  page,
}) => {
  // Clipboard permissions differ per engine, so the write is caught in the page.
  await page.addInitScript(() => {
    const w = window as unknown as { copied: string | null; refuse: boolean };
    w.copied = null;
    w.refuse = false;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (w.refuse) throw new DOMException('no', 'NotAllowedError');
          w.copied = text;
        },
      },
    });
  });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  await convertCard(page, 0);
  const card = page.locator('.job').first();

  // Page 1 at first; a click or an arrow key chooses another, and leaving the chart keeps it.
  const panel = card.locator('.page-panel');
  await expect(panel).toContainText('quick brown fox');
  await card.locator('.bar').nth(1).click();
  await page.mouse.move(0, 0);
  await expect(panel).toContainText('five dozen liquor jugs');
  await expect(card.getByRole('slider')).toHaveAttribute('aria-valuenow', '2');

  const inspect = panel.getByRole('button', { name: 'Inspect page 2' });
  await inspect.focus();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('dialog')).toHaveAccessibleName('Page 2');
  await page.keyboard.press('Escape');
  await expect(card.getByRole('dialog')).toHaveCount(0);
  await expect(inspect).toBeFocused();

  const copy = card.locator('.copy-text');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  const copied = await page.evaluate(() => (window as unknown as { copied: string }).copied);
  expect(copied).toContain('quick brown fox');
  expect(copied).toContain('five dozen liquor jugs');
  await expect(copy).toHaveText('Copy text');

  // Not allowed to: the card says so, and where the text is.
  await page.evaluate(() => {
    (window as unknown as { refuse: boolean }).refuse = true;
  });
  await copy.click();
  await expect(card.locator('.copy-note')).toHaveText("Couldn't copy the text. The text file has all of it.");

  // A page that can't be opened says so beside its own button, which is ready to press again.
  await page.evaluate(() => {
    File.prototype.arrayBuffer = () => Promise.reject(new Error('unreadable'));
  });
  await inspect.click();
  await expect(panel.locator('.page-note')).toContainText("Couldn't open the pages to compare.");
  await expect(inspect).not.toHaveAttribute('aria-busy');
  await expect(card.locator('.action-note')).toBeEmpty();
});

/** Convert the card's file, waiting for it to finish. */
async function convertCard(page: Page, index: number): Promise<void> {
  const card = page.locator('.job').nth(index);
  await card.locator('.convert').click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
}

test('two finished files offer one ZIP with each file as PDF and text (ADR 45)', async ({ page }) => {
  await page.goto('/');
  // Two inputs with the same name: their outputs must not overwrite each other in the ZIP.
  await page.setInputFiles('#file', [
    pdfFile('scan.pdf', await makeScannedPdf(page, [FOX])),
    pdfFile('scan.pdf', await makeScannedPdf(page, [JUGS])),
  ]);
  const bar = page.locator('#results');
  await expect(bar).toBeHidden();
  await convertCard(page, 0);
  await expect(bar).toBeHidden(); // one finished file has its own two links
  await convertCard(page, 1);

  // Appears directly above the first finished card.
  await expect(bar).toBeVisible();
  await expect(page.locator('#results + .job')).toHaveText(/scan\.pdf/);
  expect(
    await page.evaluate(
      () => document.getElementById('results')?.nextElementSibling === document.querySelector('.job'),
    ),
  ).toBe(true);
  const zip = page.getByRole('button', { name: 'Download all 2 files (ZIP)' });
  await expect(zip).toBeVisible();
  // Save to a folder only where the browser can (Chrome, Edge).
  const canPick = await page.evaluate(() => 'showDirectoryPicker' in window);
  await expect(page.getByRole('button', { name: 'Save all to a folder' })).toBeVisible({ visible: canPick });

  await zip.focus();
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  expect(download.suggestedFilename()).toBe('searchable-pdfs.zip');
  const files = unzipSync(new Uint8Array(await readFile(await download.path())));
  expect(Object.keys(files)).toEqual([
    'scan-ocr.pdf',
    'scan-ocr.txt',
    'scan (2)-ocr.pdf',
    'scan (2)-ocr.txt',
  ]);
  const text = (name: string) => new TextDecoder().decode(files[name]);
  for (const name of ['scan-ocr.pdf', 'scan (2)-ocr.pdf']) {
    expect(text(name).startsWith('%PDF')).toBe(true);
  }
  expect(text('scan-ocr.txt')).toContain('quick brown fox');
  expect(text('scan (2)-ocr.txt')).toContain('five dozen liquor jugs');
  // Said in words, and the button, which kept focus, is usable again with its count.
  await expect(page.locator('#results-note')).toHaveText('Downloaded searchable-pdfs.zip - 4 files.');
  await expect(zip).toBeFocused();
  await expect(zip).not.toHaveAttribute('aria-disabled');

  // A third file finishing updates the count.
  await page.setInputFiles('#file', pdfFile('third.pdf', await makeScannedPdf(page, [QUARTZ])));
  await convertCard(page, 2);
  await expect(page.getByRole('button', { name: 'Download all 3 files (ZIP)' })).toBeVisible();
});

test('saving to a folder never overwrites a file that is there (ADR 45)', async ({ page }) => {
  // The folder picker can't be driven, so a folder is faked in the page: it already holds a scan-ocr.pdf.
  await page.addInitScript(() => {
    const folder = new Map<string, Uint8Array>([['scan-ocr.pdf', new Uint8Array([1, 2, 3])]]);
    const w = window as unknown as Record<string, unknown>;
    w.folder = folder;
    w.showDirectoryPicker = async (options: unknown) => {
      w.pickerOptions = options;
      return {
        async getFileHandle(name: string, { create = false } = {}) {
          if (!folder.has(name)) {
            if (!create) throw new DOMException('not found', 'NotFoundError');
            folder.set(name, new Uint8Array());
          }
          return {
            async createWritable() {
              const chunks: Uint8Array[] = [];
              return new WritableStream<Uint8Array>({
                write: (chunk) => void chunks.push(chunk),
                close: () => void folder.set(name, new Uint8Array(chunks.flatMap((c) => [...c]))),
              });
            },
          };
        },
      };
    };
  });
  await page.goto('/');
  await page.setInputFiles('#file', [
    pdfFile('scan.pdf', await makeScannedPdf(page, [FOX])),
    pdfFile('other.pdf', await makeScannedPdf(page, [JUGS])),
  ]);
  await convertCard(page, 0);
  await convertCard(page, 1);

  const save = page.getByRole('button', { name: 'Save all to a folder' });
  await expect(save).toBeVisible();
  await save.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#results-note')).toHaveText('Saved 4 files to the folder.');
  await expect(save).toBeFocused();
  const { names, existing, options } = await page.evaluate(() => {
    const w = window as unknown as {
      folder: Map<string, Uint8Array>;
      pickerOptions: unknown;
    };
    return {
      names: [...w.folder.keys()],
      existing: [...(w.folder.get('scan-ocr.pdf') ?? [])],
      options: w.pickerOptions,
    };
  });
  expect(options).toEqual({ id: 'ocr-output', mode: 'readwrite' });
  // The file that was there is as it was; the new one took the next free name, text with it.
  expect(existing).toEqual([1, 2, 3]);
  expect(names.sort()).toEqual(
    ['other-ocr.pdf', 'other-ocr.txt', 'scan (2)-ocr.pdf', 'scan (2)-ocr.txt', 'scan-ocr.pdf'].sort(),
  );
});

test('leaving asks first while a converted file has had nothing downloaded (ADR 54)', async ({ page }) => {
  await page.goto('/');
  /** Whether the page would ask before leaving now: the browser's "Leave site?" prompt. */
  const asks = () =>
    page.evaluate(() => {
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    });
  expect(await asks()).toBe(false);

  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: /^Convert/ }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  expect(await asks()).toBe(true);

  // Either of its files counts: the visitor has what they came for.
  await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: /^Download text file/ }).click(),
  ]);
  expect(await asks()).toBe(false);
});
