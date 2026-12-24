// Sideways and upside-down pages (ADR 7): the image is turned clockwise for reading, and the text
// layer is placed as if the page had that much more /Rotate.
import type Tesseract from 'tesseract.js';
import { describe, expect, it, vi } from 'vitest';
import { recognize, type TesseractWorker } from '../src/engine/tesseract';
import { layerPlacement } from '../src/graft';
import { halveImage, renderedPixels, turnImage } from '../src/render';

/** A white PPM image, `width` x `height`, with black pixels at `marks` (x, y from the top-left). */
function ppm(width: number, height: number, marks: [number, number][] = []): ArrayBuffer {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const bytes = new Uint8Array(header.length + width * height * 3).fill(255);
  bytes.set(header);
  for (const [x, y] of marks)
    bytes.fill(0, header.length + (y * width + x) * 3, header.length + (y * width + x + 1) * 3);
  return bytes.buffer;
}

/** The black pixels of a PPM image, and its size. */
function marksOf(image: ArrayBuffer) {
  const pixels = renderedPixels(image);
  if (!pixels) throw new Error('not a PPM image');
  const marks: [number, number][] = [];
  for (let i = 0; i < pixels.width * pixels.height; i++) {
    if (pixels.data[i * 3] === 0) marks.push([i % pixels.width, Math.floor(i / pixels.width)]);
  }
  return { width: pixels.width, height: pixels.height, marks };
}

describe('turnImage', () => {
  it.each([
    [90, { width: 2, height: 4, marks: [[1, 0]] }], // the top-left corner goes to the top-right
    [180, { width: 4, height: 2, marks: [[3, 1]] }],
    [270, { width: 2, height: 4, marks: [[0, 3]] }],
  ] as const)('turns the image %i degrees clockwise', async (degrees, expected) => {
    expect(marksOf(await turnImage(ppm(4, 2, [[0, 0]]), degrees))).toEqual(expected);
  });

  it('turns every pixel, once', async () => {
    const all: [number, number][] = [
      [0, 0],
      [2, 1],
      [4, 2],
    ];
    const turned = marksOf(await turnImage(await turnImage(ppm(5, 3, all), 90), 270));
    expect(turned).toEqual({ width: 5, height: 3, marks: all });
  });

  // Turning the image clockwise must be undone by the layer placement given that much more /Rotate:
  // a word read at a point of the turned image lands on the same point of the page.
  it.each([90, 180, 270] as const)('is undone by placing the layer with %i more /Rotate', async (degrees) => {
    const [w, h] = [6, 4];
    const mark: [number, number] = [1, 0];
    const turned = marksOf(await turnImage(ppm(w, h, [mark]), degrees));
    const [tx, ty] = turned.marks[0] as [number, number];
    // At 72 dpi a pixel is a point: the pixel's centre in the layer's own space (origin bottom-left).
    const [u, v] = [tx + 0.5, turned.height - (ty + 0.5)];
    const p = layerPlacement({ x: 0, y: 0, width: w, height: h }, 0 + degrees);
    const rad = (p.rotate * Math.PI) / 180;
    const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
    expect([p.x + u * cos - v * sin, p.y + u * sin + v * cos]).toEqual([mark[0] + 0.5, h - (mark[1] + 0.5)]);
  });
});

describe('halveImage', () => {
  it('averages each 2 x 2 block', async () => {
    const pixels = renderedPixels(await halveImage(ppm(4, 2, [[2, 0]])));
    expect([pixels?.width, pixels?.height]).toEqual([2, 1]);
    expect([...(pixels?.data ?? [])]).toEqual([255, 255, 255, 191, 191, 191]);
  });
});

/**
 * A worker that trusts a reading only when the image's top-left pixel is black, which in these
 * tests means the page is the right way up: it reads that at `uprightConfidence`, any other turn at
 * 30. Readings are `words` long.
 */
function fakeWorker(words = 25, uprightConfidence = 95) {
  const recognize = vi.fn(
    async (image: Tesseract.ImageLike, _options: unknown, output?: { pdf?: boolean }) => {
      const upright = renderedPixels(image as unknown as ArrayBuffer)?.data[0] === 0;
      return {
        data: {
          text: Array.from({ length: words }, () => 'word').join(' '),
          confidence: upright ? uprightConfidence : 30,
          pdf: output?.pdf ? [upright ? 1 : 0] : null,
          rotateRadians: 0,
        },
      };
    },
  );
  const setParameters = vi.fn(async (_params: Record<string, string>) => ({}));
  const worker = { setParameters, recognize } as unknown as TesseractWorker;
  return { worker, recognize, setParameters };
}

describe('recognize on sideways and upside-down pages', () => {
  // 150 dpi: the orientation readings use the image as it is (higher resolutions are halved first).
  it('reads an upside-down page turned, after trying each quarter turn', async () => {
    const { worker, recognize: calls } = fakeWorker();
    const result = await recognize(worker, ppm(4, 2, [[3, 1]]), 150);
    expect(result).toMatchObject({ rotation: 180, confidence: 95 });
    expect([...result.layerPdf]).toEqual([1]);
    // The first reading, the four quick ones (text only), and the turned page in full.
    expect(calls).toHaveBeenCalledTimes(6);
    expect(calls.mock.calls.slice(1, 5).map(([, , output]) => output)).toEqual(Array(4).fill({ text: true }));
  });

  it('reads a sideways page turned the right way', async () => {
    // Marked at the bottom-left: turning it 90 degrees clockwise brings the mark to the top-left.
    const result = await recognize(fakeWorker().worker, ppm(4, 2, [[0, 1]]), 150);
    expect(result.rotation).toBe(90);
  });

  it('leaves a page read with confidence as it is', async () => {
    const { worker, recognize: calls } = fakeWorker();
    expect((await recognize(worker, ppm(4, 2, [[0, 0]]), 150)).rotation).toBe(0);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  // A title page, a divider, a caption: as few as one word (ADR 57).
  it.each([10, 3, 1])('reads an upside-down page of %i word(s) turned too', async (words) => {
    const { worker, recognize: calls } = fakeWorker(words);
    const result = await recognize(worker, ppm(4, 2, [[3, 1]]), 150);
    expect(result).toMatchObject({ rotation: 180, confidence: 95 });
    // Under 3 words a page is also looked at for faint ink (ADR 57); these 4 x 2 pixels have none.
    expect(calls).toHaveBeenCalledTimes(6);
  });

  it('keeps the first reading of a page of few words unless Tesseract trusts the turned one', async () => {
    // A photo or a stamp read as a few junk words reads as junk in every turn, some a little less so.
    const { worker, recognize: calls } = fakeWorker(10, 45);
    const result = await recognize(worker, ppm(4, 2, [[3, 1]]), 150);
    expect(result).toMatchObject({ rotation: 0, confidence: 30 });
    expect(calls).toHaveBeenCalledTimes(6);
    // A full page is still read in the turn Tesseract trusts more, as before (ADR 7).
    const long = await recognize(fakeWorker(25, 45).worker, ppm(4, 2, [[3, 1]]), 150);
    expect(long).toMatchObject({ rotation: 180, confidence: 45 });
  });

  it('does not try turning a page nothing was read on', async () => {
    const { worker, recognize: calls } = fakeWorker(0);
    expect((await recognize(worker, ppm(4, 2, [[3, 1]]), 150)).rotation).toBe(0);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('keeps the first reading when no turn reads better', async () => {
    const { worker, recognize: calls } = fakeWorker();
    const result = await recognize(worker, ppm(4, 2), 150); // no mark: every turn reads at 30
    expect(result).toMatchObject({ rotation: 0, confidence: 30 });
    expect(calls).toHaveBeenCalledTimes(5);
  });

  it('chooses the turn at half the resolution of a 300 dpi page, then reads it in full', async () => {
    const { worker, setParameters } = fakeWorker();
    // A 2 x 2 black block at the bottom-right stays black when halved.
    const marks: [number, number][] = [
      [2, 2],
      [3, 2],
      [2, 3],
      [3, 3],
    ];
    const result = await recognize(worker, ppm(4, 4, marks), 300);
    expect(result.rotation).toBe(180);
    expect(setParameters.mock.calls.map(([params]) => params)).toEqual([
      { user_defined_dpi: '300' },
      { user_defined_dpi: '150' },
      { user_defined_dpi: '300' },
    ]);
  });
});
