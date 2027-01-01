import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import brand from '../brand.json' with { type: 'json' };
import { convert, type FixturePage, makeScannedPdf, OLD_FORM_TEXT, OLD_PAGE_TEXT } from './fixtures';

const STANDARD_FONTS = `${dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))}/standard_fonts/`;

const PAGES: FixturePage[] = [
  { lines: ['The quick brown fox jumps over the lazy dog.', 'Registration Number 4815162342'] },
  { lines: ['Pack my box with five dozen liquor jugs.', 'Applicant Email hello@example.com'], rotate: 90 },
];

/** Text of each page of a PDF, as a PDF viewer's copy/paste would see it. */
async function pageTexts(pdf: Uint8Array, password?: string): Promise<string[]> {
  // pdf.js takes ownership of the buffer it is given, so pass a copy.
  const task = getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS, password });
  const doc = await task.promise;
  const texts: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    // pdf.js returns words and the spaces between them as separate items; collapse to single spaces.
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

async function download(page: Page, name: RegExp): Promise<Uint8Array> {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
  return new Uint8Array(await readFile(await file.path()));
}

test('page shows the brand and links to the source', async ({ page }) => {
  await page.goto('/');
  // The title starts with the brand, then says what it does (ADR 48; e2e/seo.spec.ts checks the rest).
  await expect(page).toHaveTitle(new RegExp(`^${brand.name}`));
  const sourceLink = page.getByRole('link', { name: /^github/i });
  await expect(sourceLink).toHaveAttribute('href', brand.repoUrl);
  await expect(page.locator('.eyebrow')).toContainText('Private and open source');
  await expect(page.locator('footer')).toContainText(`Created by ${brand.author}`);
  await expect(page.locator('body')).not.toContainText('%BRAND_');
});

test('icons, web manifest and social image are linked and served', async ({ page, request }) => {
  await page.goto('/');
  const head = page.locator('head');
  const hrefs = await head
    .locator('link[rel="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  expect(hrefs).toEqual(['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/manifest.webmanifest']);

  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.name).toBe(brand.name);
  const manifestIcons = (manifest.icons as { src: string }[]).map((icon) => icon.src);
  expect(manifestIcons).toEqual(['/icon-192.png', '/icon-512.png', '/icon-mask.png']);

  const ogImage = await head.locator('meta[property="og:image"]').getAttribute('content');
  expect(ogImage).toBe(`${brand.siteUrl}/social.png`);
  for (const path of [...hrefs, ...manifestIcons, '/social.png']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
  }
});

test('rejects files that are neither PDFs nor images', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file', {
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hello'),
  });
  await expect(page.locator('.job.error')).toContainText('Not a PDF or an image (JPG, PNG or WebP).');
  await expect(page.locator('#added-note')).toHaveText(
    'Added notes.txt. Not a PDF or an image (JPG, PNG or WebP).',
  );
});

test('replaces the bad text layer with fresh OCR, including rotated pages', async ({ page }) => {
  await page.goto('/');
  const input = await makeScannedPdf(page, PAGES);
  const before = await pageTexts(input);
  expect(before.join(' ')).toContain(OLD_PAGE_TEXT);
  expect(before.join(' ')).toContain(OLD_FORM_TEXT);

  await page.setInputFiles('#file', {
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 2 pages', { timeout: 120_000 });

  const output = await download(page, /searchable pdf/i);
  const after = await pageTexts(output);
  expect(after).toHaveLength(2);
  const all = after.join(' ');
  expect(all).not.toContain(OLD_PAGE_TEXT);
  expect(all).not.toContain(OLD_FORM_TEXT);
  expect(after[0]).toContain('quick brown fox');
  expect(after[0]).toContain('4815162342');
  expect(after[1]).toContain('five dozen liquor jugs');
  expect(after[1]).toContain('hello@example.com');

  const sidecar = new TextDecoder().decode(await download(page, /text file/i));
  expect(sidecar.split('\f')).toHaveLength(2);
  expect(sidecar).toContain('lazy dog');
});

/** Where a PDF viewer finds `word` on a page: its text item's origin (points) and angle (degrees). */
async function findWord(pdf: Uint8Array, pageNumber: number, word: string) {
  const task = getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS });
  const doc = await task.promise;
  const content = await (await doc.getPage(pageNumber)).getTextContent();
  await task.destroy();
  const item = content.items.find((i) => 'str' in i && i.str.startsWith(word));
  if (!item || !('transform' in item)) return null;
  const [a, b, , , x, y] = item.transform as number[];
  return { x: x as number, y: y as number, angle: (Math.atan2(b as number, a as number) * 180) / Math.PI };
}

// Tesseract measures tilts itself up to about 4 degrees; steeper ones it misses, and they read as
// empty unless measured from the pixels (ADR 16).
for (const [title, skews] of [
  ['reads tilted scans straightened and lays their text over the tilted words', [3, -2]],
  ['reads steeply tilted scans and lays their text over the tilted words', [-10, 12]],
] as const) {
  test(title, async ({ page }) => {
    await page.goto('/');
    const lines = ['Crooked scans are read straight', 'Invoice Number 2718281828'];
    const input = await makeScannedPdf(
      page,
      skews.map((skew) => ({ lines, skew })),
    );
    await page.setInputFiles('#file', {
      name: 'crooked.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(input),
    });
    await convert(page);
    await expect(page.locator('.job.done')).toContainText('Done - 2 pages', { timeout: 120_000 });
    const tiltedRow = page.locator('.job.done .totals div', { hasText: 'Tilted, read straightened' });
    await expect(tiltedRow.locator('dd')).toHaveText('2');

    const output = await download(page, /searchable pdf/i);
    for (const [i, text] of (await pageTexts(output)).entries()) {
      expect(text, `page ${i + 1}`).toContain('Crooked scans are read straight');
      expect(text, `page ${i + 1}`).toContain('2718281828');
    }
    // The fixture draws the first line's baseline from (72, 692) on the 612 x 792 page, then tilts the
    // page around its centre (306, 396). The new text must sit on the tilted words, at their angle.
    for (const [i, skew] of skews.entries()) {
      const rad = (skew * Math.PI) / 180;
      const [dx, dy] = [72 - 306, 692 - 396];
      const expected = {
        x: 306 + dx * Math.cos(rad) - dy * Math.sin(rad),
        y: 396 + dx * Math.sin(rad) + dy * Math.cos(rad),
      };
      const found = await findWord(output, i + 1, 'Crooked');
      expect(found, `page ${i + 1}`).not.toBeNull();
      expect(Math.abs((found?.x ?? 0) - expected.x), `page ${i + 1} x`).toBeLessThan(3);
      expect(Math.abs((found?.y ?? 0) - expected.y), `page ${i + 1} y`).toBeLessThan(3);
      expect(Math.abs((found?.angle ?? 0) - skew), `page ${i + 1} angle`).toBeLessThan(0.3);
    }
  });
}

// Pages fed sideways or upside down read with low confidence and are read again turned (ADR 7).
test('reads sideways and upside-down pages turned, and lays their text over the words', async ({ page }) => {
  await page.goto('/');
  const lines = [
    'Sideways pages are read the right way up',
    'Invoice Number 3141592653',
    'The quick brown fox jumps over the lazy dog',
    'Pack my box with five dozen liquor jugs',
    'How vexingly quick daft zebras jump',
    'Sphinx of black quartz, judge my vow',
  ];
  const turns = [90, 180, 270] as const;
  const input = await makeScannedPdf(
    page,
    turns.map((turned) => ({ lines, turned })),
  );
  await page.setInputFiles('#file', {
    name: 'sideways.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 3 pages', { timeout: 180_000 });
  // Tesseract reads text running top to bottom (page 3) by itself; the other two need turning.
  const turnedRow = page.locator('.job.done .totals div', {
    hasText: 'Sideways or upside down, read turned',
  });
  await expect(turnedRow.locator('dd')).toHaveText(/^[23]$/);
  const chart = page.locator('.job.done .chart'); // on the card itself, not in its details (ADR 59)
  await chart.focus();
  await chart.press('Home');
  await chart.press('ArrowRight');
  await expect(chart).toHaveAttribute('aria-valuetext', /^Page 2: .*read upside down/);

  const output = await download(page, /searchable pdf/i);
  for (const [i, text] of (await pageTexts(output)).entries()) {
    expect(text, `page ${i + 1}`).toContain('Sideways pages are read the right way up');
    expect(text, `page ${i + 1}`).toContain('3141592653');
  }
  // The fixture draws the first line's baseline from (72, 692) on a 612 x 792 image, then turns the
  // image counter-clockwise onto the page: there the word sits at these points, at that angle.
  const expected = {
    90: { x: 100, y: 72, angle: 90 },
    180: { x: 540, y: 100, angle: 180 },
    270: { x: 692, y: 540, angle: -90 },
  };
  for (const [i, turned] of turns.entries()) {
    const found = await findWord(output, i + 1, 'Sideways');
    const want = expected[turned];
    expect(found, `page ${i + 1}`).not.toBeNull();
    expect(Math.abs((found?.x ?? 0) - want.x), `page ${i + 1} x`).toBeLessThan(3);
    expect(Math.abs((found?.y ?? 0) - want.y), `page ${i + 1} y`).toBeLessThan(3);
    const angle = (((found?.angle ?? 0) - want.angle + 540) % 360) - 180;
    expect(Math.abs(angle), `page ${i + 1} angle`).toBeLessThan(0.5);
  }
});

// Two pages that used to come out wrong without a word of warning (ADR 57): a page of a few words fed
// upside down (under ADR 7's 20 words, so never tried turned), and print too faint for Tesseract to tell
// from the paper, which read as a blank page. Not every short page is caught: one whose upside-down
// reading Tesseract trusts at 50 or more stays as read (2 of 40 such pages, measured for ADR 57).
test('reads a short upside-down page turned, and a faint page on a second look', async ({ page }) => {
  await page.goto('/');
  const input = await makeScannedPdf(page, [
    { lines: ['Schedule of fees and charges'], turned: 180 },
    { lines: ['Faint print is read on a second look', 'Reference Number 2718281828'], ink: '#d0d0d0' },
  ]);
  await page.setInputFiles('#file', {
    name: 'short-and-faint.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);
  const done = page.locator('.job.done');
  await expect(done).toContainText('Done - 2 pages', { timeout: 180_000 });
  // Neither page is blank, and neither is left for the visitor to find.
  await expect(done).not.toContainText('blank page');
  await expect(done).not.toContainText('worth checking');
  const turnedRow = done.locator('.totals div', { hasText: 'Sideways or upside down, read turned' });
  await expect(turnedRow.locator('dd')).toHaveText('1');

  const texts = await pageTexts(await download(page, /searchable pdf/i));
  expect(texts[0]).toContain('Schedule of fees and charges');
  expect(texts[1]).toContain('Faint print is read on a second look');
  expect(texts[1]).toContain('2718281828');
});

// Tesseract writes right-to-left words mirrored, which viewers copied backwards (ADR 30): every word
// a viewer copies must be spelled as Tesseract read it. (pdf.js lists the words of a line from left
// to right, as it does for any right-to-left PDF; PDFKit, checked by hand, gives whole lines.)
for (const { language, font, lines } of [
  {
    language: 'heb',
    font: '"SF Hebrew", "Arial Hebrew", FreeSans, "DejaVu Sans", sans-serif',
    lines: [
      'שלום עולם, זהו מבחן של זיהוי טקסט',
      'הספר נמצא על השולחן בחדר העבודה',
      'מספר החשבונית הוא 4815162342',
    ],
  },
  {
    language: 'ara',
    font: '"Geeza Pro", "SF Arabic", FreeSans, "DejaVu Sans", sans-serif',
    lines: [
      'مرحبا بالعالم، هذا اختبار للتعرف على النص',
      'الكتاب موجود على الطاولة في المكتب',
      'رقم الفاتورة هو 4815162342',
    ],
  },
]) {
  test(`copies right-to-left text (${language}) in reading order`, async ({ page }) => {
    await page.addInitScript(
      (code) => localStorage.setItem('ocr-languages', JSON.stringify([code])),
      language,
    );
    await page.goto('/');
    const input = await makeScannedPdf(page, [{ lines, font, direction: 'rtl' }]);
    await page.setInputFiles('#file', {
      name: `${language}.pdf`,
      mimeType: 'application/pdf',
      buffer: Buffer.from(input),
    });
    await convert(page);
    await expect(page.locator('.job.done')).toContainText('Done - 1 page', { timeout: 120_000 });
    const sidecar = new TextDecoder().decode(await download(page, /text file/i));
    const [copied] = await pageTexts(await download(page, /searchable pdf/i));
    // Directional marks Tesseract adds (around digits in Arabic text) are invisible; viewers drop them.
    const words = (text: string) =>
      text
        .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '')
        .split(/\s+/)
        .filter(Boolean);
    expect(words(sidecar).length).toBeGreaterThan(10);
    expect(words(copied ?? '').sort()).toEqual(words(sidecar).sort());
    expect(copied).toContain('4815162342');
    // Tesseract reads the first line's comma as an English one, or in some fonts as a colon: the English
    // one never stays after an Arabic letter (ADR 81).
    expect(`${sidecar}\n${copied}`).not.toMatch(/\p{Script=Arabic}[,;?]/u);
  });
}

// Japanese set in vertical columns reads only with Tesseract's vertical model, which now loads with
// Japanese (ADR 31): picked alone, Japanese read such a page as garbage.
test('reads vertical Japanese with Japanese chosen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ocr-languages', JSON.stringify(['jpn'])));
  await page.goto('/');
  const columns = [
    '吾輩は猫である。名前はまだ無い。',
    'どこで生れたかとんと見当がつかぬ。',
    '何でも薄暗いじめじめした所で泣いていた。',
    '吾輩はここで始めて人間というものを見た。',
  ];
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
  await page.setInputFiles('#file', {
    name: 'vertical.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await doc.save()),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 1 page', { timeout: 120_000 });
  const sidecar = new TextDecoder().decode(await download(page, /text file/i)).replace(/\s/g, '');
  expect(sidecar).toContain('名前はまだ');
  expect(sidecar).toContain('見当がつか');
  const [copied] = await pageTexts(await download(page, /searchable pdf/i));
  expect(copied?.replace(/\s/g, '')).toContain('名前はまだ');
});

// A PDF protected only by an owner password converts, and stays protected the same way (ADR 35).
test('converts a PDF protected by an owner password and keeps its protection', async ({ page }) => {
  await page.goto('/');
  const input = await readFile(
    new URL('../packages/core/test/fixtures/encrypted/aes-256.pdf', import.meta.url),
  );
  await page.setInputFiles('#file', { name: 'protected.pdf', mimeType: 'application/pdf', buffer: input });
  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 1 page', { timeout: 120_000 });
  const output = await download(page, /searchable pdf/i);
  expect(new TextDecoder('latin1').decode(output)).toContain('/Encrypt');
  const [text] = await pageTexts(output);
  expect(text).toContain('Protected');
});

// A PDF that needs a password converts once it is typed, even if its owner forbids changes and
// copying; the result needs the same password, and its pages aren't saved part-way (ADR 53).
test('converts a PDF that needs a password, and the result needs it too', async ({ page }) => {
  await page.goto('/');
  const input = await readFile(
    new URL('../packages/core/test/fixtures/encrypted/user-no-changes.pdf', import.meta.url),
  );
  await page.setInputFiles('#file', { name: 'statement.pdf', mimeType: 'application/pdf', buffer: input });
  const field = page.getByLabel('Password for statement.pdf');
  await field.fill('user');
  await field.press('Enter');
  await expect(page.locator('.job-status')).toHaveText('Ready - 1 page');
  await convert(page);
  const card = page.locator('.job.done');
  await expect(card).toContainText('Done - 1 page', { timeout: 120_000 });
  await expect(card.locator('.job-note')).toHaveText(
    'The searchable PDF opens with the same password. The text file has none.',
  );
  // Nothing of it was kept for resuming (other files' pages stay saved until their PDF is downloaded).
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
  expect(databases).not.toContain('ocr-jobs');
  const output = await download(page, /searchable pdf/i);
  expect(new TextDecoder('latin1').decode(output)).toContain('/Encrypt');
  expect((await pageTexts(output, 'user'))[0]).toContain('Protected');
  await expect(pageTexts(output)).rejects.toThrow(/password/i);
});

test('takes the password off a converted PDF, without converting it again (ADR 82)', async ({ page }) => {
  await page.goto('/');
  const input = await readFile(
    new URL('../packages/core/test/fixtures/encrypted/user-aes-256.pdf', import.meta.url),
  );
  await page.setInputFiles('#file', { name: 'statement.pdf', mimeType: 'application/pdf', buffer: input });
  const field = page.getByLabel('Password for statement.pdf');
  await field.fill('user');
  await field.press('Enter');
  await expect(page.getByRole('button', { name: 'Download without password' })).toBeVisible();
  await convert(page);
  const card = page.locator('.job.done');
  await expect(card).toContainText('Done - 1 page', { timeout: 120_000 });
  // Downloaded first as it is: it still needs the password, and the card says what to do after.
  const before = await download(page, /searchable pdf/i);
  expect(new TextDecoder('latin1').decode(before)).toContain('/Encrypt');
  const offer = card.getByRole('group', { name: 'Password of statement.pdf' });
  const remove = offer.getByRole('button', { name: 'Remove the password' });
  await expect(remove).toHaveAccessibleDescription(/anyone who has the searchable PDF can open/);
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(offer.getByRole('status')).toHaveText(
    'Password removed. Download the searchable PDF again to get it without one.',
  );
  await expect(remove).toHaveCount(0);
  await expect(card.getByRole('link', { name: /searchable pdf/i })).toBeFocused();
  await expect(card.locator('.job-note')).toHaveText(
    'Neither file has a password: anyone who has them can open them.',
  );
  const output = await download(page, /searchable pdf/i);
  expect(new TextDecoder('latin1').decode(output)).not.toContain('/Encrypt');
  expect((await pageTexts(output))[0]).toContain('Protected');
});

test('cancel stops a running job', async ({ page }) => {
  // Stopping workers mid-page once left an unhandled rejection in WebKit (a job sent to a worker
  // that had just been terminated).
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto('/');
  // Long enough that it can't finish before the click lands, even on a fast or busy machine.
  const input = await makeScannedPdf(
    page,
    Array.from({ length: 120 }, () => PAGES[0] as FixturePage),
  );
  await page.setInputFiles('#file', {
    name: 'long.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(input),
  });
  await convert(page);
  // Let it get into recognition, so cancelling has to stop running workers.
  await expect(page.locator('.job-status')).toContainText(/Page \d+ of 120/, { timeout: 60_000 });
  // Pages finish in bursts (one per worker), so match the first progress update of any page; with 120
  // pages the click still lands early. Fail fast (not after the test timeout) if it was missed.
  await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 15_000 });
  await expect(page.locator('.job.cancelled')).toContainText('Cancelled', { timeout: 30_000 });
  await expect(page.getByRole('link', { name: /searchable pdf/i })).toHaveCount(0);
  // A page that was still finishing reports in late: by now a stray rejection or progress update from
  // the stopped workers would have landed. Neither may show, nor overwrite the card.
  await page.waitForTimeout(1000);
  expect(pageErrors).toEqual([]);
  await expect(page.locator('.job-status')).toHaveText('Cancelled');
  await expect(page.locator('.job-detail')).not.toContainText('if this tab closes');
});

test('reads a page too large to render at 300 dpi (about A1)', async ({ page }) => {
  // Rendering is capped at 50 megapixels, a ~150 MB image here. Handed to Tesseract.js as a Blob,
  // WebKit could not read it back ("File could not be read! Code=0").
  await page.goto('/');
  const doc = await PDFDocument.load(await makeScannedPdf(page, PAGES.slice(0, 1)));
  doc.getPage(0).scale(2.75, 2.75); // 1683 x 2178 points
  await page.setInputFiles('#file', {
    name: 'poster.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await doc.save()),
  });
  await convert(page);
  const finished = page.locator('.job.done, .job.error');
  await expect(finished).toHaveCount(1, { timeout: 120_000 });
  await expect(finished).toContainText('Done - 1 page');
  const [text] = await pageTexts(await download(page, /searchable pdf/i));
  expect(text).toContain('quick brown fox');
  expect(text).toContain('4815162342');
});
