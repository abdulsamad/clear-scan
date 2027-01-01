// The comparison's find box (ADR 49): one search for both sides, counted per side, marked where it sits
// with a custom highlight, and stepped through page by page, after a try and after converting.

import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { goToPage } from './comparison';
import { addDigitalPage, type FixturePage, makeScannedPdf } from './fixtures';

/** Pure scans: no text layer at all, so whatever the find box finds there, only OCR found. */
const FOX: FixturePage = { lines: ['The quick brown fox jumps over the lazy dog.'], imageOnly: true };
const JUGS: FixturePage = { lines: ['Pack my box with five dozen liquor jugs.'], imageOnly: true };
const QUARTZ: FixturePage = { lines: ['Sphinx of black quartz, judge my vow.'], imageOnly: true };
const ZEBRAS: FixturePage = { lines: ['How vexingly quick daft zebras jump.'], imageOnly: true };
/** Pages that are never tried: a file has six or more before trying some is offered (ADR 64). */
const REST: FixturePage[] = Array.from({ length: 5 }, () => ({ lines: [], imageOnly: true }));

const drop = (page: Page, name: string, pdf: Uint8Array) =>
  page.setInputFiles('#file', { name, mimeType: 'application/pdf', buffer: Buffer.from(pdf) });

/** How many ranges the find box's highlight holds; -1 when it isn't in the page's registry. */
const marked = (page: Page) => page.evaluate(() => CSS.highlights.get('compare-find')?.size ?? -1);

/** A text layer's text as the find box reads it: its text nodes, a line break for each <br>. */
const layerText = (layer: Locator) =>
  layer.evaluate((root) => {
    let text = '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) text += node.data;
      else if (node.nodeName === 'BR') text += '\n';
    }
    return text;
  });

/** A page's text built from pdf.js's items as core's readText builds it, from the file itself. */
async function readText(pdf: Uint8Array, page: number): Promise<string> {
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const { items } = await (
    await (await task.promise).getPage(page)
  ).getTextContent({ includeMarkedContent: true, disableNormalization: true });
  await task.destroy();
  return items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
}

/** Try these pages of the file just dropped, and wait for the comparison to open on the first. */
async function tryPages(page: Page, pages: string): Promise<Locator> {
  const card = page.locator('.job');
  const input = card.getByRole('textbox', { name: /^Which pages do you want to try/ });
  await input.fill(pages);
  await input.press('Enter');
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible({ timeout: 120_000 });
  return compare;
}

test('after a try: counts each side, marks the word and steps through the tried pages with it', async ({
  page,
}) => {
  await page.goto('/');
  await drop(page, 'scan.pdf', await makeScannedPdf(page, [FOX, JUGS, QUARTZ, ZEBRAS, ...REST]));
  const compare = await tryPages(page, '1-4');
  await expect(compare).toHaveAccessibleName('Page 1');
  const find = compare.getByRole('searchbox', { name: 'Find a word on both sides' });
  const original = compare.locator('.compare-pane.original .compare-count');
  const result = compare.locator('.compare-pane.result .compare-count');
  const status = compare.locator('.compare-found');
  const previousMatch = compare.getByRole('button', { name: 'Previous page with a match' });
  const nextMatch = compare.getByRole('button', { name: 'Next page with a match' });
  // Not focused on opening: Next keeps that. Nothing typed, nothing counted or to go to.
  await expect(compare.getByRole('button', { name: 'Next', exact: true })).toBeFocused();
  await expect(find).toHaveAttribute('type', 'search');
  await expect(original).toHaveText('');
  await expect(status).toHaveText('');
  await expect(nextMatch).toBeHidden();
  await expect(previousMatch).toBeHidden();
  // Pages are the file's own (ADR 72): one not tried can't be shown, and a note says which can.
  await expect(compare.locator('.compare-goto')).toContainText(`of ${4 + REST.length}`);
  await goToPage(compare, 5);
  await expect(compare.locator('.compare-goto-note')).toHaveText("Page 5 wasn't tried. Tried: 1-4.");
  await expect(compare).toHaveAccessibleName('Page 1');

  // A word only OCR found: the pure scan has no text to search, the searchable side has it once.
  await find.fill('quick');
  await expect(original).toHaveText('No text');
  await expect(result).toHaveText('1 match');
  await expect.poll(() => marked(page)).toBe(1);
  await expect(status).toHaveText('1 of 2 pages');
  await expect(nextMatch).toBeEnabled();
  await expect(previousMatch).toBeDisabled();
  // Read out from a polite live region once typing pauses.
  const live = compare.locator('.compare-announce[role=status]');
  await expect(live).toHaveAttribute('role', 'status');
  await expect(live).toHaveText(
    'Page 1: original no text, searchable 1 match. 1 of 2 tried pages with a match.',
  );

  // A phrase across the layer's spans: OCR words, and the spaces between them, are separate runs.
  await find.fill('JUMPS   over the');
  await expect(result).toHaveText('1 match');
  const crosses = await page.evaluate(() => {
    const [range] = [...(CSS.highlights.get('compare-find') ?? [])] as Range[];
    return range ? range.startContainer !== range.endContainer : null;
  });
  expect(crosses).toBe(true);
  // The mark covers exactly the phrase found, from its first letter to its last.
  const markedText = await page.evaluate(() =>
    ([...(CSS.highlights.get('compare-find') ?? [])] as Range[]).map((range) => range.toString()),
  );
  expect(markedText.map((text) => text.replace(/\s+/g, ' ').toLowerCase())).toEqual(['jumps over the']);

  // The arrow keys move the caret in the box; they don't change the page.
  await find.press('ArrowLeft');
  await find.press('ArrowLeft');
  await find.press('ArrowRight');
  await expect(compare).toHaveAccessibleName('Page 1');
  expect(await find.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(15);

  // Enter goes to the next page with a match, Shift+Enter back.
  await find.fill('quick');
  await expect(status).toHaveText('1 of 2 pages');
  await find.press('Enter');
  await expect(compare).toHaveAccessibleName('Page 4');
  await expect(status).toHaveText('2 of 2 pages');
  await expect(result).toHaveText('1 match');
  await expect(nextMatch).toBeDisabled();
  await expect(previousMatch).toBeEnabled();
  await expect.poll(() => marked(page)).toBe(1);
  await find.press('Enter'); // nowhere further to go
  await expect(compare).toHaveAccessibleName('Page 4');
  await find.press('Shift+Enter');
  await expect(compare).toHaveAccessibleName('Page 1');
  // Off a page with a match, the status counts them without a place; the buttons still know the way.
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(result).toHaveText('No matches');
  await expect(status).toHaveText('2 pages');
  await nextMatch.click();
  await expect(compare).toHaveAccessibleName('Page 4');

  // A word on no page.
  await find.fill('xylophone');
  await expect(result).toHaveText('No matches');
  await expect(status).toHaveText('No matches');
  await expect.poll(() => marked(page)).toBe(0);

  // The query stays across closing and opening again, and is marked again; the registry is emptied
  // while the dialog is closed.
  await find.fill('zebras');
  await expect(result).toHaveText('1 match');
  await compare.getByRole('button', { name: 'Close' }).click();
  await expect(compare).toBeHidden();
  await expect.poll(() => marked(page)).toBe(-1); // emptied in the close event, a task after hiding
  await page.locator('.job').getByRole('button', { name: 'Compare pages' }).click();
  await expect(compare).toBeVisible();
  await expect(compare).toHaveAccessibleName('Page 4');
  await expect(find).toHaveValue('zebras');
  await expect(result).toHaveText('1 match');
  await expect.poll(() => marked(page)).toBe(1);

  // Esc empties the box and leaves the dialog open; in the empty box it closes the dialog.
  await find.press('Escape');
  await expect(find).toHaveValue('');
  await expect(compare).toBeVisible();
  await expect(result).toHaveText('');
  await expect(status).toHaveText('');
  await expect.poll(() => marked(page)).toBe(0);
  await find.press('Escape');
  await expect(compare).toBeHidden();
  await expect.poll(() => marked(page)).toBe(-1);
});

test('after converting: a phrase on both sides of a digital page, and the pages that have it', async ({
  page,
}) => {
  await page.goto('/');
  // Page 3 is born digital, with real text kept as is on both sides, its phrase across a line break.
  const input = await addDigitalPage(await makeScannedPdf(page, [FOX, JUGS]), [
    'A digital page, its text real: the quick brown fox jumps over',
    'the lazy dog. Nothing on this page was scanned or read again.',
    'Its r\u00e9sum\u00e9 and its resume are both here.',
  ]);
  await drop(page, 'mixed.pdf', input);
  const card = page.locator('.job');
  await card.getByRole('button', { name: 'Convert all 3 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  const output = new Uint8Array(await readFile(await download.path()));

  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare).toHaveAccessibleName('Page 1');
  const find = compare.getByRole('searchbox', { name: 'Find a word on both sides' });
  const original = compare.locator('.compare-pane.original');
  const result = compare.locator('.compare-pane.result');
  const status = compare.locator('.compare-found');

  await find.fill('over the');
  await expect(original.locator('.compare-count')).toHaveText('No text');
  await expect(result.locator('.compare-count')).toHaveText('1 match');
  await expect(status).toHaveText('1 of 2 pages');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(
    'Page 1: original no text, searchable 1 match. 1 of 2 pages with a match.',
  );
  // Each side's layer holds exactly the text core reads for pages not on screen.
  await expect(result.locator('.endOfContent')).toHaveCount(1);
  expect(await layerText(result.locator('.textLayer'))).toBe(await readText(output, 1));

  await find.press('Enter');
  await expect(compare).toHaveAccessibleName('Page 3');
  await expect(original.locator('.compare-count')).toHaveText('1 match');
  await expect(result.locator('.compare-count')).toHaveText('1 match');
  await expect(status).toHaveText('2 of 2 pages');
  await expect.poll(() => marked(page)).toBe(2);
  await expect(original.locator('.endOfContent')).toHaveCount(1);
  expect(await layerText(original.locator('.textLayer'))).toBe(await readText(input, 3));
  expect(await layerText(result.locator('.textLayer'))).toBe(await readText(output, 3));
  // A two-word query matches on both sides of the digital page.
  await find.fill('quick brown');
  await expect(original.locator('.compare-count')).toHaveText('1 match');
  await expect(result.locator('.compare-count')).toHaveText('1 match');
  await expect(status).toHaveText('2 of 2 pages');

  // Typing wins over the dialog's page keys.
  await find.press('ArrowLeft');
  await find.press('ArrowRight');
  await expect(compare).toHaveAccessibleName('Page 3');
  await find.press('Shift+Enter');
  await expect(compare).toHaveAccessibleName('Page 1');

  // Accents are ignored until the query has some; then only that spelling counts. Page 3, read in the
  // background while page 1 is shown, is folded again for the accented query there, not in the key.
  await find.fill('resume');
  await expect(status).toHaveText('1 page');
  await find.fill('r\u00e9sum\u00e9');
  await expect(status).toHaveText('1 page');
  await find.press('Enter');
  await expect(compare).toHaveAccessibleName('Page 3');
  await expect(original.locator('.compare-count')).toHaveText('1 match');
  await expect(result.locator('.compare-count')).toHaveText('1 match');
  await find.fill('resume');
  await expect(original.locator('.compare-count')).toHaveText('2 matches');
  await expect(result.locator('.compare-count')).toHaveText('2 matches');

  await find.press('Escape');
  await expect(find).toHaveValue('');
  await expect(compare).toBeVisible();
  await find.press('Escape');
  await expect(compare).toHaveCount(0); // closed and let go of, as after converting
  await expect(card.getByRole('button', { name: 'Compare pages' })).toBeVisible();
});

test('finds a word in vertical Japanese, which pdf.js reads a character per line', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ocr-languages', JSON.stringify(['jpn'])));
  await page.goto('/');
  const columns = ['吾輩は猫である。名前はまだ無い。', 'どこで生れたかとんと見当がつかぬ。'];
  const png = await page.evaluate(async (lines) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1700, height: 2200 });
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000';
    ctx.font = '48px "Hiragino Mincho ProN", "IPAMincho", "IPAGothic", serif';
    await document.fonts.load(ctx.font, lines.join(''));
    // Columns from right to left, characters from top to bottom.
    for (const [i, line] of lines.entries()) {
      for (const [j, ch] of [...line].entries()) ctx.fillText(ch, 1500 - i * 110, 200 + j * 56);
    }
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b as Blob), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
  }, columns);
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(Buffer.from(png, 'base64'));
  doc.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
  for (const _ of REST) doc.addPage([612, 792]);
  await drop(page, 'vertical.pdf', await doc.save());
  const compare = await tryPages(page, '1');
  const result = compare.locator('.compare-pane.result');
  await expect(result.locator('.textLayer br').first()).toBeAttached();
  await compare.getByRole('searchbox', { name: 'Find a word on both sides' }).fill('名前');
  await expect(result.locator('.compare-count')).toHaveText('1 match');
  await expect(compare.locator('.compare-found')).toHaveText('1 of 1 page');
  await expect.poll(() => marked(page)).toBe(1);
});

test('finds a right-to-left phrase typed in reading order', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ocr-languages', JSON.stringify(['heb'])));
  await page.goto('/');
  const pdf = await makeScannedPdf(page, [
    {
      lines: ['הספר נמצא על השולחן בחדר העבודה'],
      font: '"SF Hebrew", "Arial Hebrew", FreeSans, "DejaVu Sans", sans-serif',
      direction: 'rtl',
      imageOnly: true,
    },
    ...REST,
  ]);
  await drop(page, 'hebrew.pdf', pdf);
  const compare = await tryPages(page, '1');
  const find = compare.getByRole('searchbox', { name: 'Find a word on both sides' });
  const result = compare.locator('.compare-pane.result .compare-count');
  // pdf.js lists the words as they stand, left to right; typed in reading order, they're found.
  await find.fill('השולחן');
  await expect(result).toHaveText('1 match');
  await find.fill('הספר נמצא');
  await expect(result).toHaveText('1 match');
  await expect.poll(() => marked(page)).toBe(1);
});
