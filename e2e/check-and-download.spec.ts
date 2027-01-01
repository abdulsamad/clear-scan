// After converting: compare a finished file's pages side by side (ADR 44), and download or save a
// batch of finished files in one go (ADR 45).

import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { dragDown, goToPage, setOverlay } from './comparison';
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
  await expect(card.locator('.actions .btn')).toHaveText([/Searchable PDF/, /Text file/, /Compare pages/]);
  await expect(card.getByRole('dialog')).toHaveCount(0); // nothing opened until asked

  // From the keyboard (a click doesn't focus a button in WebKit), so focus has somewhere to return to.
  await open.focus();
  await page.keyboard.press('Enter');
  const compare = card.getByRole('dialog');
  await expect(compare).toBeVisible();
  await expect(compare).toHaveAccessibleName('Page 1');
  await expect(compare.getByRole('textbox', { name: 'Go to page, 1 to 2' })).toHaveValue('1');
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
  const loads = () =>
    page.evaluate(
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
  // Asked again until they are gone: right after the dialog closed, CI once still got both.
  await expect.poll(loads).toEqual([false, false]); // revoked

  // One file's pages at a time: a waiting file's preview, opened beside it, closes when this one opens.
  const six = Array.from({ length: 6 }, () => QUARTZ); // long enough to offer trying some (ADR 64)
  await page.setInputFiles('#file', pdfFile('next.pdf', await makeScannedPdf(page, six)));
  const waiting = page.locator('.job').nth(1);
  await expect(waiting.getByRole('textbox', { name: /^Which pages do you want to try/ })).toBeVisible();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('dialog')).toBeVisible();
  await expect(waiting.getByRole('textbox', { name: /^Which pages do you want to try/ })).toHaveCount(0);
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

test('both sides zoom and move as one, and stay sharp and selectable (ADR 67)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // sizes are read as soon as a step is pressed
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  await expect(compare.locator('.result .textLayer')).toContainText('quick brown fox');
  const zoomIn = compare.getByRole('button', { name: 'Zoom in' });
  const zoomOut = compare.getByRole('button', { name: 'Zoom out' });
  const fit = compare.locator('.compare-zoom-level');

  // It opens growing from 97% of its size: measured from then on.
  await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));
  const word = compare.locator('.result .textLayer span', { hasText: 'quick' }).first();
  const fittedWord = (await word.boundingBox())!;
  /** Each side: where its page sits in its window, how many times as wide it is, its image's pixels. */
  const sides = () =>
    compare.locator('.compare-pane').evaluateAll((panes) =>
      panes.map((pane) => {
        const box = pane.querySelector<HTMLElement>('.compare-page')!;
        const frame = pane.querySelector('.compare-window')!.getBoundingClientRect();
        const rect = box.getBoundingClientRect();
        return {
          left: Math.round(rect.left - frame.left),
          top: Math.round(rect.top),
          ratio: rect.width / frame.width,
          pixels: pane.querySelector<HTMLImageElement>('.compare-image')!.naturalWidth,
        };
      }),
    );
  /** Both pages are the same size at the same spot. Not their images: they are drawn again one by one. */
  const same = async () => {
    const [original, result] = await sides();
    expect({ ...original, pixels: 0 }).toEqual({ ...result, pixels: 0 });
    return result!;
  };

  const fitted = await same();
  expect(fitted.ratio).toBeCloseTo(1, 2);
  // Its line takes no room: the print would be off its text on a long page, and the page could be moved in it.
  const line = await compare.locator('.result .compare-page').evaluate((el: HTMLElement) => {
    el.scrollLeft = 50;
    return [el.offsetWidth - el.clientWidth, el.scrollLeft];
  });
  expect(line).toEqual([0, 0]);
  await expect(fit).toHaveText('100%');
  await expect(zoomOut).toHaveAttribute('aria-disabled', 'true');

  await zoomIn.click();
  await expect(fit).toHaveText('150%');
  await zoomIn.click();
  await expect(fit).toHaveText('200%');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText('Zoom 200%');
  // Drawn again for the size shown, not the fitted image enlarged.
  await expect.poll(async () => (await sides()).every((s) => s.pixels >= fitted.pixels * 1.9)).toBe(true);
  const zoomed = await same();
  expect(zoomed.ratio).toBeCloseTo(2, 2);
  const zoomedWord = (await word.boundingBox())!; // its text grew as much as the page
  expect(zoomedWord.width / fittedWord.width).toBeCloseTo(2, 1);
  expect(zoomedWord.height / fittedWord.height).toBeCloseTo(2, 1);
  expect(zoomed.left).toBeLessThan(0); // from the middle, so the page's left is out of view

  // Scrolling moves both pages alike, from one edge to the other.
  const pages = compare.locator('.compare-pages');
  const scrollTo = (left: number) =>
    pages.evaluate(async (el, x) => {
      el.scrollLeft = x;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return el.clientWidth;
    }, left);
  await scrollTo(0);
  expect((await same()).left).toBe(0);
  await scrollTo(1e6);
  const end = await same();
  const frameWidth = (await compare.locator('.compare-window').first().boundingBox())!.width;
  expect(Math.abs(end.left + frameWidth)).toBeLessThanOrEqual(2); // twice as wide: its right edge shows

  // Ctrl and the wheel, as a trackpad's pinch arrives: the spot under the pointer stays there.
  await compare.getByRole('button', { name: 'Fit width' }).click();
  await expect(fit).toHaveText('100%');
  const spot = (await compare.locator('.result .compare-page').boundingBox())!;
  const pointer = { x: spot.x + spot.width * 0.3, y: spot.y + 200 };
  await pages.evaluate((el, { x, y }) => {
    for (let i = 0; i < 3; i++)
      el.dispatchEvent(
        new WheelEvent('wheel', { ctrlKey: true, deltaY: -20, clientX: x, clientY: y, cancelable: true }),
      );
  }, pointer);
  await expect(fit).toHaveText('182%');
  const after = (await compare.locator('.result .compare-page').boundingBox())!;
  expect(Math.abs((pointer.x - after.x) / after.width - 0.3)).toBeLessThan(0.005);
  expect(Math.abs((pointer.y - after.y) / after.height - 200 / spot.height)).toBeLessThan(0.005);
  await same();

  // The zoom stays from page to page; the keys change it, and one pressed in the find box doesn't.
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(fit).toHaveText('182%');
  await page.keyboard.press('+');
  await expect(fit).toHaveText('200%');
  await page.keyboard.press('+');
  await expect(fit).toHaveText('300%');
  await expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
  await compare.getByRole('searchbox').press('0');
  await expect(fit).toHaveText('300%');

  // Finding a word off to the side brings it into view on the page moved to.
  await scrollTo(1e6);
  await compare.getByRole('searchbox').fill('quick');
  await compare.getByRole('button', { name: 'Previous page with a match' }).click();
  await expect(compare).toHaveAccessibleName('Page 1');
  await expect
    .poll(async () => {
      const at = await word.boundingBox();
      const frame = await compare.locator('.result .compare-window').boundingBox();
      return Boolean(at && frame && at.x >= frame.x && at.x + at.width <= frame.x + frame.width);
    })
    .toBe(true);
  // It is where the pointer finds it, so it can be selected there.
  const run = (await word.boundingBox())!;
  await word.dblclick({ position: { x: 20, y: run.height / 2 } }); // its run may hold the next word too
  // The range, not the selection's own text, which Firefox leaves empty once a text field has been used.
  expect(await page.evaluate(() => getSelection()?.getRangeAt(0).toString().trim())).toBe('quick');

  await compare.getByRole('button', { name: 'Fit width' }).click();
  await expect(fit).toHaveText('100%');
  expect((await same()).left).toBe(0);
});

test('a zoomed page is drawn sharp though the browser is slow to encode it (ADR 67)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: /^Convert/ }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  const images = compare.locator('.compare-image[src]');
  await expect(images).toHaveCount(2);
  const widths = () => images.evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth));
  const [fitted] = (await widths()) as [number];
  // What Chromium's toBlob does on a busy machine: it encodes in idle time and, short of that, only after 6.7 s.
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
      toBlob.call(this, (blob) => void setTimeout(() => done(blob), 6700), ...rest);
    };
  });
  await compare.getByRole('button', { name: 'Zoom in' }).click();
  await compare.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await widths()).every((width) => width >= fitted * 1.9)).toBe(true);
});

test('a zoom step glides from what shows, both sides alike, and a pinch does not (ADR 70)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: /^Convert/ }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));

  /**
   * Do `act`, and hold any glide it starts at `at` ms (none by default: to its end). Both pages' widths over
   * their window's: right before, right after, and there; and how many glides there were.
   */
  const step = (act: { click: string } | { wheel: number[] }, at?: number) =>
    compare.evaluate(
      (dialog, { act, at }) => {
        const boxes = [...dialog.querySelectorAll<HTMLElement>('.compare-page')];
        const ratios = () =>
          boxes.map((box) => box.getBoundingClientRect().width / box.parentElement!.clientWidth);
        const before = ratios();
        if ('click' in act) dialog.querySelector<HTMLElement>(act.click)!.click();
        else {
          const [clientX, clientY] = [innerWidth * 0.7, innerHeight / 2];
          const wheel = { ctrlKey: true, bubbles: true, cancelable: true, clientX, clientY };
          for (const deltaY of act.wheel)
            boxes[1]!.dispatchEvent(new WheelEvent('wheel', { ...wheel, deltaY }));
        }
        const glides = boxes.flatMap((box) => box.getAnimations());
        for (const glide of glides) glide.pause();
        for (const glide of glides) glide.currentTime = 0;
        const after = ratios();
        for (const glide of glides) at === undefined ? glide.finish() : (glide.currentTime = at);
        return { before, after, there: ratios(), glides: glides.length };
      },
      { act, at },
    );
  const bothAt = ([original, result]: number[], ratio: number) => {
    expect(original).toBeCloseTo(ratio, 2);
    expect(result).toBeCloseTo(ratio, 2);
  };

  // It starts at the size that showed, and goes through the ones between.
  const first = await step({ click: '.compare-zoom-in' }, 40);
  expect(first.glides).toBe(2);
  bothAt(first.after, 1);
  expect(first.there[1]).toBeGreaterThan(1.05);
  expect(first.there[1]).toBeLessThan(1.45);
  expect(first.there[0]).toBeCloseTo(first.there[1]!, 3);
  // Pressed again on the way, it goes on from there, and ends where two steps lead.
  const second = await step({ click: '.compare-zoom-in' });
  bothAt(second.after, first.there[1]!);
  bothAt(second.there, 2);
  // A notch of a mouse wheel is a step too. A trackpad's pinch comes in small parts: each shows at once.
  expect((await step({ wheel: [120] })).glides).toBe(2);
  // Nor does a large part of one glide, until it has paused.
  const pinch = await step({ wheel: [-4, -40] });
  expect(pinch.glides).toBe(0);
  expect(pinch.there[1]).toBeGreaterThan(pinch.before[1]!);
  await page.waitForTimeout(300);
  expect((await step({ wheel: [-40] })).glides).toBe(2);
  // Movement goes with reduced motion.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const still = await step({ click: '.compare-zoom-fit' });
  expect(still.glides).toBe(0);
  bothAt(still.after, 1);
});

test('zooming keeps the word being checked in view, and the arrows then move over the page (ADR 71)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' }); // places are read as soon as a step is pressed
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [ODD, FOX])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  const [original, result] = [
    compare.locator('.compare-pane.original'),
    compare.locator('.compare-pane.result'),
  ];
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  const fit = compare.locator('.compare-zoom-level');
  const zoomIn = compare.getByRole('button', { name: 'Zoom in' });

  /** Is `word` wholly in view on the searchable side? */
  const wordShows = (word: string) =>
    compare.evaluate((dialog, word) => {
      const view = dialog.querySelector('.compare-pages')!.getBoundingClientRect();
      const frame = dialog.querySelector('.result .compare-window')!.getBoundingClientRect();
      const text = document.createTreeWalker(
        dialog.querySelector('.result .textLayer')!,
        NodeFilter.SHOW_TEXT,
      );
      while (text.nextNode()) {
        const start = text.currentNode.textContent!.indexOf(word);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(text.currentNode, start);
        range.setEnd(text.currentNode, start + word.length);
        const box = range.getBoundingClientRect();
        const [left, right] = [box.left - frame.left, frame.right - box.right];
        const [top, bottom] = [box.top - view.top, view.bottom - box.bottom];
        return Math.min(left, right, top, bottom) > -1;
      }
      return null;
    }, word);

  // A doubtful word, with what was read, through every step in and back.
  await setOverlay(compare, 'Doubtful words');
  await goToOddWord(compare, original);
  for (const key of ['+', '+', '+', '-', '-', '-']) {
    await page.keyboard.press(key);
    await expect(result.locator('.doubt-ring')).toBeInViewport({ ratio: 1 });
    await expect(result.locator('.doubt-read')).toBeInViewport({ ratio: 1 });
    await expect(original.locator('.doubt-ring')).toBeInViewport({ ratio: 1 });
  }
  await expect(fit).toHaveText('100%');
  // At the edge of its window it is still the word, though what was read reaches past it.
  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await compare.evaluate(async (dialog) => {
    const ring = dialog.querySelector('.result .doubt-ring')!.getBoundingClientRect();
    const frame = dialog.querySelector('.result .compare-window')!.getBoundingClientRect();
    dialog.querySelector('.compare-pages')!.scrollLeft -= frame.right - ring.right - 8;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await expect(result.locator('.doubt-ring')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('+');
  await expect(result.locator('.doubt-ring')).toBeInViewport({ ratio: 1 });
  await expect(result.locator('.doubt-read')).toBeInViewport({ ratio: 1 });
  // A word searched for after it is the one being checked: this one is at the other end of its line.
  await page.keyboard.press('0');
  await compare.getByRole('searchbox').fill('dog');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(/with a match\.$/);
  for (const zoom of ['150%', '200%', '300%']) {
    await zoomIn.click();
    await expect(fit).toHaveText(zoom);
    expect(await wordShows('dog')).toBe(true);
  }
  await compare.getByRole('button', { name: 'Fit width' }).click();
  await setOverlay(compare, 'Doubtful words', false);

  // A match, which is at the start of its line at the top of the page: far from the middle.
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(result.locator('.textLayer')).toContainText('quick');
  await compare.getByRole('searchbox').fill('quick');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(/with a match\.$/);
  for (const zoom of ['150%', '200%', '300%']) {
    await zoomIn.click();
    await expect(fit).toHaveText(zoom);
    expect(await wordShows('quick')).toBe(true);
  }

  // The focus is on a button: the arrows move over the page all the same, and never turn it.
  await zoomIn.focus();
  const scrolled = () =>
    compare.locator('.compare-pages').evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop }));
  const from = await scrolled();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  const to = await scrolled();
  expect(to.left).toBeGreaterThan(from.left);
  expect(to.top).toBeGreaterThan(from.top);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  expect(await scrolled()).toEqual(from);
  await expect(compare).toHaveAccessibleName('Page 2');
  // Fitting again, they turn it.
  await page.keyboard.press('0');
  await page.keyboard.press('ArrowLeft');
  await expect(compare).toHaveAccessibleName('Page 1');
});

test('a word found before its page is drawn is the one zoomed on (ADR 71)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [JUGS, FOX])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  const said = compare.locator('.compare-announce[role=status]');
  await compare.getByRole('searchbox').fill('dog'); // both pages are read for it
  await expect(said).toHaveText(/with a match\.$/);

  // The next page's images stay on their way.
  await page.evaluate(() => {
    HTMLImageElement.prototype.decode = () => new Promise(() => {});
  });
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  const word = compare.locator('.result .textLayer span', { hasText: 'quick' }).first();
  await expect(word).toBeAttached();
  await compare.getByRole('searchbox').fill('quick');
  await expect(said).toHaveText(/with a match\.$/);
  for (const zoom of ['150%', '200%', '300%']) {
    await compare.getByRole('button', { name: 'Zoom in' }).click();
    await expect(compare.locator('.compare-zoom-level')).toHaveText(zoom);
    await expect(word).toBeInViewport({ ratio: 0.9 });
  }
});

test('the comparison goes to a page, shows text boxes, copies a selection and saves the file (ADR 72)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The clipboard is off limits to a page under test in some browsers: what would be copied is kept here.
  await page.addInitScript(() => {
    const kept = { writeText: async (text: string) => void (document.documentElement.dataset.copied = text) };
    Object.defineProperty(navigator, 'clipboard', { value: kept });
  });
  await page.goto('/');
  await page.setInputFiles(
    '#file',
    pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS, QUARTZ, FOX])),
  );
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 4 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await expect(compare).toHaveAccessibleName('Page 1');
  await expect(compare.locator('.compare-name')).toHaveText('report.pdf');
  await expect(compare.locator('.compare-stats')).toHaveText(/^9 words on this page/);

  // Finding and what shows over the pages are on top; paging, the zoom and what to do next below.
  const [head, foot] = [compare.locator('.compare-head'), compare.locator('.compare-foot')];
  await expect(head.getByRole('searchbox')).toBeVisible();
  await expect(head.getByRole('button', { name: 'Overlays' })).toBeVisible();
  await expect(foot.getByRole('button', { name: 'Export searchable PDF' })).toBeVisible();
  // A row of the menu can be pressed right up to the menu's edges.
  const overlays = compare.locator('.compare-more');
  await head.getByRole('button', { name: 'Overlays' }).click();
  await overlays.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const menuBox = (await overlays.boundingBox())!;
  const rowBox = (await overlays.locator('.compare-boxes').boundingBox())!;
  for (const [x, on] of [
    [menuBox.x + 3, true],
    [menuBox.x + menuBox.width - 3, false],
  ] as const) {
    await page.mouse.click(x, rowBox.y + rowBox.height / 2);
    await expect(overlays.getByRole('checkbox', { name: 'Text boxes' })).toBeChecked({ checked: on });
  }
  await page.keyboard.press('Escape');
  await expect(overlays).toBeHidden();
  // Fit width is there only while there is something to fit, and + stays under the pointer.
  const [zoomIn, fit] = [
    foot.getByRole('button', { name: 'Zoom in' }),
    foot.getByRole('button', { name: 'Fit width' }),
  ];
  await expect(fit).toBeHidden();
  await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));
  const plus = await zoomIn.boundingBox();
  await zoomIn.click();
  await expect(fit).toBeVisible();
  expect(await zoomIn.boundingBox()).toEqual(plus);
  await fit.click();
  await expect(fit).toBeHidden();
  // Ctrl+F, or Cmd+F, is the find box's: the browser's looks at this page only.
  await page.keyboard.press('ControlOrMeta+f');
  await expect(head.getByRole('searchbox')).toBeFocused();

  // To any page by its number, and to those nearby from their pictures; each says where it is. Esc gives up a
  // number half typed, and leaves the comparison open.
  const number = compare.getByRole('textbox', { name: 'Go to page, 1 to 4' });
  await number.fill('4');
  await number.press('Escape');
  await expect(number).toHaveValue('1');
  await expect(compare).toHaveAccessibleName('Page 1');
  await goToPage(compare, 3);
  await expect(compare).toHaveAccessibleName('Page 3');
  const nearby = compare.getByRole('group', { name: 'Nearby pages' }).getByRole('button');
  await expect(nearby.locator('img[src]')).toHaveCount(4);
  await expect(nearby.nth(2)).toHaveAttribute('aria-current', 'page');
  await compare.getByRole('button', { name: 'Page 2', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(number).toHaveValue('2');
  await expect(compare.getByRole('button', { name: 'Page 2', exact: true })).toBeFocused();

  // A box around each run of text, not around the spaces, and only when asked for.
  const layer = compare.locator('.compare-pane.result .textLayer');
  await expect(layer).toContainText('five dozen liquor jugs');
  const word = layer.locator('span', { hasText: 'with' }).first();
  await expect(word).toHaveCSS('outline-style', 'none');
  await setOverlay(compare, 'Text boxes');
  await expect(word).toHaveCSS('outline-style', 'solid');
  for (const blank of await layer.locator('span.blank').all())
    await expect(blank).toHaveCSS('outline-style', 'none');

  // Dragging over a word offers to copy it or find it in the file.
  const tools = compare.getByRole('toolbar', { name: 'Selected text' });
  await expect(tools).toBeHidden();
  const select = async () => {
    const box = (await word.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(tools).toBeVisible();
  };
  await select();
  await expect(tools).toContainText('1 word selected');
  await tools.getByRole('button', { name: 'Copy text' }).click();
  await expect(tools.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-copied', /wit/);
  await tools.getByRole('button', { name: 'Find' }).click();
  await expect(tools).toBeHidden();
  await expect(compare.getByRole('searchbox')).toHaveValue(/wit/);
  await expect(compare.locator('.compare-pane.result .compare-count')).toHaveText('1 match');
  // Again with the find box used, when Firefox gives a selection's text as empty; another page leaves it behind.
  await select();
  await expect(tools).toContainText('1 word selected');
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(tools).toBeHidden();

  // The whole file, as from its card.
  const download = page.waitForEvent('download');
  await compare.getByRole('button', { name: 'Export searchable PDF' }).click();
  expect((await download).suggestedFilename()).toBe('report-ocr.pdf');
});

test('the whole find box takes a click, and pages arrive over a placeholder and fade for a mouse only (ADR 72)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // What comes and goes too fast to look for: placeholders by what they stand for, and the pages left.
  await page.addInitScript(() => {
    const seen = { page: 0, thumb: 0, leaving: 0 };
    Object.assign(window, { seen });
    new MutationObserver((changes) => {
      for (const { target, addedNodes } of changes) {
        if (target instanceof HTMLElement && target.hasAttribute('data-drawing'))
          seen[target.matches('.compare-page') ? 'page' : 'thumb']++;
        for (const node of addedNodes)
          if (node instanceof HTMLCanvasElement && node.matches('.compare-leaving')) seen.leaving++;
      }
    }).observe(document, { subtree: true, childList: true, attributeFilter: ['data-drawing'] });
  });
  const seen = () =>
    page.evaluate(() => ({
      ...(window as unknown as { seen: Record<'page' | 'thumb' | 'leaving', number> }).seen,
    }));
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS, QUARTZ])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 3 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');

  // Placeholders while the pages and their pictures are drawn, and none after.
  const images = compare.locator('.compare-image[src]');
  await expect(images).toHaveCount(2);
  await expect(compare.locator('.compare-thumb img[src]')).toHaveCount(3);
  await expect(compare.locator('[data-drawing]')).toHaveCount(0);
  const opened = await seen();
  expect(opened.page).toBeGreaterThanOrEqual(2);
  expect(opened.thumb).toBeGreaterThanOrEqual(1);
  expect(opened.leaving).toBe(0);

  // With a mouse the page left fades out and is gone; from the keyboard pages change at once.
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect.poll(async () => (await seen()).leaving).toBe(1);
  await expect(compare.locator('.compare-leaving')).toHaveCount(0);
  await expect(compare.locator('[data-drawing]')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(compare).toHaveAccessibleName('Page 1');
  await page.keyboard.press('ArrowRight');
  await expect(compare).toHaveAccessibleName('Page 2');
  expect((await seen()).leaving).toBe(1);

  // Anywhere in the find box: its edge, where the status goes, and the arrows while there is nothing to find.
  const field = compare.getByRole('searchbox');
  const find = (await compare.locator('.compare-find').boundingBox())!;
  for (const share of [0.005, 0.5, 0.8, 0.93, 0.98]) {
    await compare.getByRole('button', { name: 'Zoom in' }).focus();
    await page.mouse.click(find.x + find.width * share, find.y + find.height / 2);
    await expect(field).toBeFocused();
  }
  // With a word in it the status still leads to the field, and the arrows are the arrows'.
  await field.fill('dozen');
  await expect(compare.locator('.compare-found')).not.toBeEmpty();
  await compare.getByRole('button', { name: 'Zoom in' }).focus();
  await compare.locator('.compare-found').click();
  await expect(field).toBeFocused();
});

test('on a phone a zoomed page moves under the fingers, and the other side is at the same spot (ADR 67)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  const result = compare.locator('.compare-pane.result .compare-page');
  const original = compare.locator('.compare-pane.original .compare-page');
  await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
  await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));
  // The bars leave the page more than half of the screen, and nothing sticks out sideways (ADR 72).
  const room = await compare.evaluate((el) => ({
    pages: el.querySelector('.compare-pages')!.clientHeight / innerHeight,
    fits: el.scrollWidth <= el.clientWidth,
  }));
  expect(room.pages).toBeGreaterThan(0.5);
  await expect(compare.locator('.compare-foot').getByRole('button', { name: 'View options' })).toBeVisible();
  expect(room.fits).toBe(true);

  const before = (await result.boundingBox())!;
  const word = result.locator('.textLayer span', { hasText: 'quick' }).first();
  const wordBefore = (await word.boundingBox())!;
  // Two fingers move apart to twice the distance, and both 20 px up. Plain events with their touches
  // set: desktop browsers don't all have, or let a page make, real ones.
  await compare.locator('.compare-pages').evaluate((el) => {
    const send = (type: string, xs: number[], clientY: number) => {
      const touches = xs.map((clientX) => ({ clientX, clientY }));
      el.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { touches }));
    };
    send('touchstart', [130, 230], 400);
    send('touchmove', [80, 280], 380);
    send('touchend', [], 0);
  });
  await expect(compare.locator('.compare-zoom-level')).toHaveText('200%');
  const after = (await result.boundingBox())!;
  expect(after.width / before.width).toBeCloseTo(2, 1);
  // Its text grew as much and still lies on the same words.
  const wordAfter = (await word.boundingBox())!;
  expect(wordAfter.width / wordBefore.width).toBeCloseTo(2, 1);
  expect(wordAfter.height / wordBefore.height).toBeCloseTo(2, 1);
  expect((wordAfter.x - after.x) / after.width).toBeCloseTo((wordBefore.x - before.x) / before.width, 2);
  // The spot that was between the fingers is between them still.
  expect(Math.abs((180 - after.x) / after.width - (180 - before.x) / before.width)).toBeLessThan(0.01);
  expect(Math.abs((380 - after.y) / after.height - (400 - before.y) / before.height)).toBeLessThan(0.01);
  await compare.getByRole('radio', { name: 'Original' }).check();
  await expect(original).toBeVisible();
  expect(await original.boundingBox()).toEqual(after);
});

/** Letters English doesn't have, one word to a page: read as something else, and with little confidence. */
const ODD: FixturePage = { lines: [...FOX.lines, 'How \u046a\u0464\u046e quick daft zebras jump.'] };
/** Tesseract may doubt another word there too, a different one in each browser: go to the odd one. */
async function goToOddWord(compare: Locator, original: Locator) {
  const next = compare.getByRole('button', { name: 'Next doubtful word' });
  for (;;) {
    await next.click();
    await expect(original.locator('.doubt-ring')).toHaveCount(1);
    const read = await compare.locator('.doubt-read bdi').textContent();
    if (!/^[a-z]+\W?$/i.test(read ?? '')) return read as string;
  }
}

test('doubtful words are marked, and stepped through over the pages (ADR 68)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  // Straight, tilted, and upside down: the marks are on the word wherever it lies.
  const pdf = await makeScannedPdf(page, [FOX, ODD, { ...ODD, skew: 4 }, { ...ODD, turned: 180 }]);
  await page.setInputFiles('#file', pdfFile('report.pdf', pdf));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 4 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  const [original, result] = [
    compare.locator('.compare-pane.original'),
    compare.locator('.compare-pane.result'),
  ];
  const status = compare.locator('.compare-doubt-status');
  const previous = compare.getByRole('button', { name: 'Previous doubtful word' });
  // Counted and marked only when asked for.
  const show = compare.locator('.show-doubts');
  await expect(show).not.toBeChecked();
  await expect(status).toBeHidden();
  await expect(previous).toBeHidden();
  await compare.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(compare).toHaveAccessibleName('Page 2');
  await expect(compare.locator('.doubt-mark')).toHaveCount(0);
  await setOverlay(compare, 'Doubtful words');
  await expect(result.locator('.doubt-mark').first()).toBeVisible();
  await expect(status).toBeVisible();
  await expect(status).toHaveText(/^\d+$/);
  await setOverlay(compare, 'Doubtful words', false);
  await expect(status).toBeHidden();
  // The score over the page says how many this page has, and marks them too.
  const score = compare.getByRole('button', { name: /^\d+ doubtful words?$/ });
  await expect(score).toHaveAttribute('aria-pressed', 'false');
  await score.click();
  await expect(score).toHaveAttribute('aria-pressed', 'true');
  await expect(show).toBeChecked();
  await expect(result.locator('.doubt-mark').first()).toBeVisible();
  await compare.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(previous).toHaveAttribute('aria-disabled', 'true');
  await expect(compare.locator('.doubt-ring')).toHaveCount(0); // none looked at yet

  for (const n of [2, 3, 4]) {
    const read = await goToOddWord(compare, original);
    await expect(compare).toHaveAccessibleName(`Page ${n}`);
    await expect(compare.locator('.compare-announce[role=status]')).toHaveText(
      new RegExp(`^Page ${n}, doubtful word \\d+ of \\d+, read as `),
    );
    // Marked on the searchable side only; ringed at the same spot on both.
    await expect(result.locator('.doubt-mark').first()).toBeVisible();
    await expect(original.locator('.doubt-mark')).toHaveCount(0);
    // Measured at one moment: the word is scrolled to again once its page is laid out.
    const place = (pane: Locator) =>
      pane.locator('.compare-page').evaluate((page) => {
        const [ring, box] = [
          page.querySelector('.doubt-ring')!.getBoundingClientRect(),
          page.getBoundingClientRect(),
        ];
        return { x: ring.x - box.x + ring.width / 2, y: ring.y - box.y + ring.height / 2 };
      });
    const [there, here] = [await place(original), await place(result)];
    expect(here.x).toBeCloseTo(there.x, 0);
    expect(here.y).toBeCloseTo(there.y, 0);
    // And that spot is where its text lies: the run in the text layer that holds what was read.
    const run = result.locator('.textLayer span', { hasText: read }).first();
    const [text, ring] = await run.evaluate((span) => {
      const ring = span.closest('.compare-page')!.querySelector('.doubt-ring')!;
      return [
        span.getBoundingClientRect().toJSON() as DOMRect,
        ring.getBoundingClientRect().toJSON() as DOMRect,
      ];
    });
    expect(ring.x + ring.width / 2).toBeGreaterThan(text.x - 4);
    expect(ring.x + ring.width / 2).toBeLessThan(text.x + text.width + 4);
    expect(Math.abs(ring.y + ring.height / 2 - (text.y + text.height / 2))).toBeLessThan(8);
  }

  // Back over the pages, to the first one of all; there the button stops, but keeps the focus.
  await previous.focus();
  while ((await previous.getAttribute('aria-disabled')) !== 'true') await page.keyboard.press('Enter');
  await expect(status).toHaveText(/^1 of \d+$/);
  await expect(previous).toBeFocused();

  // With a word in the find box, what was read is still what is read out, on another page too: the find
  // box speaks half a second after a page changes, and would talk over it.
  await compare.getByRole('searchbox').fill('fox');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(/with a match\.$/);
  await goToOddWord(compare, original);
  await page.waitForTimeout(1000);
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(
    /doubtful word \d+ of \d+, read as /,
  );
  // Until the find box is used again.
  await compare.getByRole('searchbox').fill('quick');
  await expect(compare.locator('.compare-announce[role=status]')).toHaveText(/with a match\.$/);
  await compare.getByRole('searchbox').fill('');

  // Zoomed in, the next one is brought into view.
  for (let i = 0; i < 3; i++) await compare.getByRole('button', { name: 'Zoom in' }).click();
  await goToOddWord(compare, original);
  await expect(result.locator('.doubt-ring')).toBeInViewport({ ratio: 1 });
  await expect(result.locator('.doubt-read')).toBeInViewport({ ratio: 1 });
  // Turning the page leaves the word behind.
  await compare.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(compare.locator('.doubt-ring')).toHaveCount(0);
  await expect(status).toHaveText(/^\d+$/);
  // Off again, nothing is left on the pages.
  await compare.getByRole('button', { name: 'Next doubtful word' }).click();
  await expect(compare.locator('.doubt-ring')).toHaveCount(2);
  await setOverlay(compare, 'Doubtful words', false);
  await expect(compare.locator('.compare-doubts > *')).toHaveCount(0);
  await expect(status).toHaveText(/^\d+$/);
});

test('on a phone a doubtful word is shown on the searchable side (ADR 68)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, ODD])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  await card.getByRole('button', { name: 'Compare pages' }).click();
  const compare = card.getByRole('dialog');
  await setOverlay(compare, 'Doubtful words');
  await compare.getByRole('radio', { name: 'Original' }).check();
  await goToOddWord(compare, compare.locator('.compare-pane.original'));
  await expect(compare.getByRole('radio', { name: 'Searchable' })).toBeChecked();
  await expect(compare.locator('.doubt-read')).toBeInViewport({ ratio: 1 });
  expect(await compare.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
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
  await compare.getByRole('button', { name: 'Find a word' }).click();
  await expect(compare.getByRole('searchbox')).toBeFocused();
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

test('on a phone the comparison is a sheet: what lies over it goes first, and it is pulled down to close (ADR 72)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await page.setInputFiles('#file', pdfFile('report.pdf', await makeScannedPdf(page, [FOX, JUGS])));
  const card = page.locator('.job').first();
  await card.getByRole('button', { name: 'Convert all 2 pages' }).click();
  await expect(card).toHaveClass(/\bdone\b/, { timeout: 120_000 });
  const compare = card.getByRole('dialog');
  const open = async () => {
    await card.getByRole('button', { name: 'Compare pages' }).click();
    await expect(compare.locator('.compare-image[src]')).toHaveCount(2);
    await compare.evaluate((dialog) => Promise.all(dialog.getAnimations().map((a) => a.finished)));
  };
  await open();
  const top = async () => (await compare.boundingBox())!.y;
  const rest = await top();
  expect(rest).toBeGreaterThan(0); // the page behind shows over it, and doesn't scroll
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden');

  // Close, Esc and Back (a cancel) put the find box away, with what it marked, and leave the comparison.
  const find = compare.getByRole('button', { name: 'Find a word' });
  const field = compare.getByRole('searchbox');
  const away = [
    () => compare.getByRole('button', { name: 'Close search' }).click(),
    () => page.keyboard.press('Escape'),
    () => compare.evaluate((dialog) => dialog.dispatchEvent(new Event('cancel', { cancelable: true }))),
  ];
  for (const putAway of away) {
    await find.click();
    await field.fill('fox');
    await expect(compare.locator('.compare-pane.result .compare-count')).toHaveText('1 match');
    await putAway();
    await expect(field).toBeHidden();
    await expect(compare.locator('.compare-pane.result .compare-count')).toHaveText('');
    await expect(compare).toBeVisible();
  }

  // How the page read, with its doubtful words' share. The line of figures is a wide screen's.
  await expect(compare.locator('.compare-score-text')).toHaveText(/^\d+% confidence$/);
  await expect(compare.locator('.compare-stats')).toHaveCount(0);

  // The view options are a sheet over it, which a pull closes alone.
  const options = compare.locator('.compare-more');
  await compare.getByRole('button', { name: 'View options' }).click();
  await expect(options).toBeVisible();
  await options.getByRole('checkbox', { name: 'Text boxes' }).check();
  await expect(compare).toHaveClass(/\bshow-boxes\b/);
  await dragDown(options, [500, 520, 540, 541], 150);
  await expect(options).toBeVisible();
  await dragDown(options, [500, 560, 620], 16);
  await expect(options).toBeHidden();
  await expect(compare).toBeVisible();

  // The page's own number, typed: one the file has, and one it doesn't.
  const number = compare.getByRole('textbox', { name: 'Go to page, 1 to 2' });
  await number.fill('2');
  await number.press('Enter');
  await expect(compare).toHaveAccessibleName('Page 2');
  await number.fill('9');
  await number.press('Enter');
  await expect(compare.locator('.compare-goto-note')).toHaveText('This file has pages 1 to 2.');
  await expect(number).toHaveValue('2');

  // Pulled a little and held it goes back up; far, or with a flick, it closes: by its top or by the page.
  const [head, pages] = [compare.locator('.compare-head'), compare.locator('.compare-pages')];
  for (const part of [head, pages]) {
    await dragDown(part, [60, 100, 140, 141, 142], 150);
    await expect.poll(top).toBe(rest);
    await dragDown(part, [60, 200, 340, 460, 461], 150);
    await expect(compare).toHaveCount(0);
    await open();
  }
  await dragDown(head, [60, 110, 160], 16);
  await expect(compare).toHaveCount(0);
  await open();
  // Not while the page is scrolled down: that drag scrolls it.
  await pages.evaluate((el) => (el.scrollTop = 40));
  const scrolled = await pages.evaluate((el) => el.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  await dragDown(pages, [60, 200, 340, 460], 16);
  expect(await top()).toBe(rest);
  await compare.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(compare).toHaveCount(0);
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
  await expect(hint).toBeHidden();
  // Asked once, not until it is true: the note goes by itself, so waiting would hide one shown wrongly.
  const shown = () => hint.evaluate((el) => el.classList.contains('shown'));

  // Not on the searchable side, where the text can be selected.
  await expect(result.locator('.textLayer')).toContainText('quick brown fox');
  await result.locator('.compare-page').click();
  expect(await shown()).toBe(false);

  // Again if need be: whether the original has text is known only once its text has been looked for.
  await expect(async () => {
    await original.locator('.compare-page').click();
    expect(await shown()).toBe(true);
  }).toPass({ timeout: 10_000 });
  await expect(hint).toHaveText(
    'This is the original scan, only an image. Select its text on the searchable side.',
  );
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
  await original.locator('.compare-page').click();
  expect(await shown()).toBe(false);
});

test('a finished card shows a page of its chart and opens it (ADR 59)', async ({ page }) => {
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
