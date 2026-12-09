import { describe, expect, it } from 'vitest';
import { cleanForReading, otsu } from '../src/clean';
import type { PixelImage } from '../src/skew';

/** An RGB page of one grey, with `ink` drawn as rectangles [x, y, width, height] of `inkGrey`. */
function page(paper: number, ink: [number, number, number, number][], inkGrey = 0): PixelImage {
  const width = 60;
  const height = 40;
  const data = new Uint8Array(width * height * 3).fill(paper);
  for (const [x0, y0, w, h] of ink) {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) data.fill(inkGrey, (y * width + x) * 3, (y * width + x) * 3 + 3);
  }
  return { width, height, channels: 3, data };
}
const at = (image: PixelImage, x: number, y: number) => image.data[(y * image.width + x) * 3];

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
