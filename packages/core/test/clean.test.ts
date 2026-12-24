import { describe, expect, it } from 'vitest';
import { cleanForReading, marksOfWriting, otsu } from '../src/clean';
import type { PixelImage } from '../src/skew';

type Rect = [x: number, y: number, width: number, height: number];

/** An RGB page of one grey, with `ink` drawn as rectangles of `inkGrey`. */
function page(paper: number, ink: Rect[], inkGrey = 0, width = 60, height = 40): PixelImage {
  const image = { width, height, channels: 3, data: new Uint8Array(width * height * 3).fill(paper) };
  for (const rect of ink) draw(image, rect, inkGrey);
  return image;
}
function draw(image: PixelImage, [x0, y0, w, h]: Rect, grey: number) {
  const { width, channels, data } = image;
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++)
      data.fill(grey, (y * width + x) * channels, (y * width + x) * channels + 3);
}
const at = (image: PixelImage, x: number, y: number) => image.data[(y * image.width + x) * image.channels];
/** The same page with `channels` channels (1: grey, 4: RGBA with opaque alpha). */
function withChannels(image: PixelImage, channels: 1 | 4): PixelImage {
  const data = new Uint8Array(image.width * image.height * channels).fill(255);
  for (let i = 0; i < image.width * image.height; i++)
    for (let c = 0; c < Math.min(channels, 3); c++) data[i * channels + c] = image.data[i * 3 + c] ?? 0;
  return { ...image, channels, data };
}

/** A "letter": big enough not to be a speck. */
const LETTER: [number, number, number, number] = [10, 10, 6, 12];

describe('cleanForReading', () => {
  it('paints specks with the paper beside them, and leaves print alone', async () => {
    const image = page(200, [LETTER, [40, 20, 1, 1], [50, 5, 2, 2]], 30);
    // A grey page: some pixels in between black and white, as anti-aliased scans have.
    image.data.fill(120, 0, 3 * 60 * 2);
    const result = await cleanForReading(image, 200);
    expect(result).toEqual({ specks: 2, bitonal: false });
    expect(at(image, 40, 20)).toBe(200);
    expect(at(image, 51, 6)).toBe(200);
    expect(at(image, 12, 15)).toBe(30);
  });

  it('keeps the dot of an i or a full stop (more than 4 pixels at 200 dpi)', async () => {
    const image = page(255, [LETTER, [30, 20, 3, 2]]);
    image.data.fill(120, 0, 3 * 60 * 2);
    expect((await cleanForReading(image, 200)).specks).toBe(0);
    expect(at(image, 31, 21)).toBe(0);
  });

  it('scales the speck size with the resolution', async () => {
    const blob: [number, number, number, number] = [30, 20, 3, 3]; // 9 pixels
    const at200 = page(255, [LETTER, blob]);
    at200.data.fill(120, 0, 3 * 60 * 2);
    expect((await cleanForReading(at200, 200)).specks).toBe(0);
    const at400 = page(255, [LETTER, blob]);
    at400.data.fill(120, 0, 3 * 60 * 2);
    expect((await cleanForReading(at400, 400)).specks).toBe(1);
  });

  it('closes one-pixel gaps in black-and-white strokes', async () => {
    // A stroke broken in two, and a speck: a 1-bit scan.
    const image = page(255, [
      [10, 10, 2, 6],
      [10, 17, 2, 6],
      [40, 30, 1, 1],
    ]);
    const result = await cleanForReading(image, 200);
    expect(result).toEqual({ specks: 1, bitonal: true });
    expect(at(image, 10, 16)).toBe(0); // the gap is ink now
    expect(at(image, 40, 30)).toBe(255); // the speck is paper
    expect(at(image, 13, 16)).toBe(255); // nothing grew outward
  });

  it('does not close gaps on a grey page', async () => {
    const image = page(255, [
      [10, 10, 2, 6],
      [10, 17, 2, 6],
    ]);
    image.data.fill(120, 0, 3 * 60 * 2);
    await cleanForReading(image, 200);
    expect(at(image, 10, 16)).toBe(255);
  });

  it('paints with the lighter paper either side of the speck, at the page edges too', async () => {
    const image = page(200, [LETTER, [30, 20, 1, 1], [0, 30, 1, 1], [59, 30, 1, 1]], 30);
    image.data.fill(120, 0, 3 * 60 * 2);
    draw(image, [29, 20, 1, 1], 180); // a soft edge on the left: not ink, but not the paper either
    expect((await cleanForReading(image, 200)).specks).toBe(3);
    expect(at(image, 30, 20)).toBe(200);
    expect(at(image, 0, 30)).toBe(200);
    expect(at(image, 59, 30)).toBe(200);
  });

  it('counts greys per black pixel: a sparse grey page is grey, not black and white', async () => {
    // A few in-between greys on a nearly empty page: under 0.5% of the page, but the soft edge of
    // the only stroke on it. Its speck is painted with the paper's own grey, not white.
    const image = page(240, [LETTER, [40, 20, 1, 1]]);
    draw(image, [16, 10, 1, 10], 120);
    expect(await cleanForReading(image, 200)).toEqual({ specks: 1, bitonal: false });
    expect(at(image, 40, 20)).toBe(240);
  });

  it('removes single pixels at any resolution, and nothing bigger when that is all a speck can be', async () => {
    const image = page(255, [LETTER, [30, 20, 1, 1], [40, 20, 2, 1]]);
    image.data.fill(120, 0, 3 * 60 * 2);
    expect((await cleanForReading(image, 50)).specks).toBe(1);
    expect(at(image, 30, 20)).toBe(255);
    expect(at(image, 40, 20)).toBe(0);
  });

  it('cleans grey and RGBA images, leaving alpha alone', async () => {
    const rgb = page(200, [LETTER, [40, 20, 1, 1]], 30);
    rgb.data.fill(120, 0, 3 * 60 * 2);
    for (const channels of [1, 4] as const) {
      const image = withChannels(rgb, channels);
      expect((await cleanForReading(image, 200)).specks).toBe(1);
      expect(at(image, 40, 20)).toBe(200);
      expect(at(image, 12, 15)).toBe(30);
      if (channels === 4) expect(image.data.filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
    }
  });

  it('leaves a page that is not print (more ink runs than one per 10 pixels) as it is', async () => {
    const image = page(255, []);
    for (let y = 0; y < 40; y++) for (let x = (y % 2) * 2; x < 60; x += 4) draw(image, [x, y, 1, 1], 0);
    const before = image.data.slice();
    expect(await cleanForReading(image, 200)).toEqual({ specks: 0, bitonal: true });
    expect(image.data).toEqual(before);
  });

  it('pauses on a tall page, and stops there when pause throws (Cancel)', async () => {
    const tall = () => {
      const image = page(255, [LETTER, [5, 500, 1, 1]], 0, 60, 600);
      image.data.fill(120, 0, 3 * 60 * 2);
      return image;
    };
    let pauses = 0;
    await cleanForReading(tall(), 200, async () => void pauses++);
    expect(pauses).toBeGreaterThan(1);

    const image = tall();
    const cancelled = cleanForReading(image, 200, async () => {
      throw new DOMException('Cancelled', 'AbortError');
    });
    await expect(cancelled).rejects.toThrow('Cancelled');
    expect(at(image, 5, 500)).toBe(0);
  });

  it('joins ink that touches only at a corner into one blob', async () => {
    // Two 2-pixel pieces touching diagonally: 4 pixels, one speck, not two.
    const image = page(255, [LETTER, [30, 20, 2, 1], [32, 21, 2, 1]]);
    image.data.fill(120, 0, 3 * 60 * 2);
    expect((await cleanForReading(image, 200)).specks).toBe(1);
  });
});

describe('otsu', () => {
  it('splits a page between its ink and its paper', () => {
    const histogram = new Uint32Array(256);
    histogram[30] = 100;
    histogram[200] = 900;
    const threshold = otsu(histogram);
    expect(threshold).toBeGreaterThan(30);
    expect(threshold).toBeLessThanOrEqual(200);
  });
});

describe('marksOfWriting', () => {
  /** A row of `count` letters, 6 x 12 pixels each, on a 400 x 60 page. */
  const letters = (count: number, paper = 255, ink = 0) =>
    page(
      paper,
      Array.from({ length: count }, (_, i): Rect => [10 + i * 12, 20, 6, 12]),
      ink,
      400,
      60,
    );

  it('counts ink blobs the size of letters', async () => {
    expect(await marksOfWriting(letters(24), 200)).toBe(24);
    expect(await marksOfWriting(withChannels(letters(24), 1), 200)).toBe(24);
  });

  it('finds none on a blank page, whatever else is on it', async () => {
    const blank = letters(0);
    draw(blank, [0, 0, 400, 3], 0); // a scanner's dark edge, as wide as the page
    draw(blank, [20, 30, 360, 1], 60); // a ruled line
    draw(blank, [200, 10, 1, 1], 0); // specks
    draw(blank, [300, 45, 2, 2], 0);
    expect(await marksOfWriting(blank, 200)).toBe(0);
    const edge = page(255, [[0, 0, 30, 400]], 0, 400, 400); // a dark band down the side, taller than writing
    expect(await marksOfWriting(edge, 200)).toBe(0);
  });

  it('counts faint ink, but not what shows through from the other side', async () => {
    expect(await marksOfWriting(letters(24, 255, 220), 200)).toBe(24);
    expect(await marksOfWriting(letters(24, 255, 235), 200)).toBe(0);
    // Against the paper's own grey, not white.
    expect(await marksOfWriting(letters(24, 200, 170), 200)).toBe(24);
    expect(await marksOfWriting(letters(24, 200, 186), 200)).toBe(0);
  });

  it('sizes a mark by the resolution', async () => {
    // 12 pixels tall is 1.5 mm at 200 dpi and 0.5 mm at 600 dpi: a letter, then a speck.
    expect(await marksOfWriting(letters(24), 600)).toBe(0);
  });

  it('finds none on a page that is not print (a halftone, noise)', async () => {
    const image = page(255, [], 0, 400, 60);
    for (let y = 0; y < 60; y++) for (let x = y % 2; x < 400; x += 2) draw(image, [x, y, 1, 1], 0);
    expect(await marksOfWriting(image, 200)).toBe(0);
  });
});
