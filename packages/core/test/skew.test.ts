import { describe, expect, it, vi } from 'vitest';
import { recognize, stopWorker, type TesseractWorker } from '../src/engine/tesseract';
import { renderedPixels } from '../src/render';
import { estimateSkew, type PixelImage } from '../src/skew';

// 75 dpi, the resolution the measurement works at anyway: a quarter of the pixels of 150 dpi, so
// these tests stay fast on a busy CI machine.
const DPI = 75;
const [WIDTH, HEIGHT] = [638, 825]; // US Letter at 75 dpi
const LINES = 28;
const [FIRST_BASELINE, LINE_GAP, LINE_HEIGHT] = [100, 21, 7];

/** Per line, which columns of the straight page are ink: word-sized bars with gaps between. */
const WORD_MASKS = (() => {
  // Word widths from a small fixed generator, so every run draws the same page.
  let seed = 11;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  return Array.from({ length: LINES }, () => {
    const mask = new Uint8Array(WIDTH);
    for (let u = 75; u < 540;) {
      const width = 12 + Math.floor(random() * 45);
      mask.fill(1, u, Math.min(u + width, 550));
      u += width + 7;
    }
    return mask;
  });
})();

const pages = new Map<string, PixelImage>();

/**
 * A page of text-like ink: 28 lines of word-sized dark bars, the whole page then tilted `degrees`
 * counter-clockwise around its centre, as a crooked scan of a printed page would be. Drawn at
 * `dpi` (the layout is the same at any resolution). Pages are made once and shared: nothing changes
 * them.
 */
function tiltedPage(degrees: number, channels = 1, dpi = DPI): PixelImage {
  const key = `${degrees}/${channels}/${dpi}`;
  const cached = pages.get(key);
  if (cached) return cached;
  const scale = dpi / DPI;
  const [width, height] = [Math.round(WIDTH * scale), Math.round(HEIGHT * scale)];
  const data = new Uint8Array(width * height * channels).fill(255);
  const [cx, cy] = [width / 2, height / 2];
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Where this pixel was on the straight page (y grows downwards, so CCW rises to the right),
      // in 75 dpi units.
      const [dx, dy] = [x - cx, y - cy];
      const u = Math.floor((cx + dx * cos - dy * sin) / scale);
      const v = (cy + dx * sin + dy * cos) / scale;
      // Line i's ink sits just above its baseline: (baseline - LINE_HEIGHT, baseline].
      const line = Math.ceil((v - FIRST_BASELINE) / LINE_GAP);
      const inLine = v > FIRST_BASELINE + line * LINE_GAP - LINE_HEIGHT;
      if (!inLine || !WORD_MASKS[line]?.[u]) continue;
      data.fill(20, (y * width + x) * channels, (y * width + x + 1) * channels);
    }
  }
  const page = { width, height, channels, data };
  pages.set(key, page);
  return page;
}

/** The bytes renderPage would make of `image`: a PPM. */
function ppm(image: PixelImage): ArrayBuffer {
  const header = new TextEncoder().encode(`P6\n${image.width} ${image.height}\n255\n`);
  const bytes = new Uint8Array(header.length + image.data.length);
  bytes.set(header);
  bytes.set(image.data, header.length);
  return bytes.buffer;
}

describe('estimateSkew', () => {
  it.each([-25, -12, -6, -4, 0, 3, 8, 10, 15])('measures a page tilted %i degrees', async (degrees) => {
    const estimate = await estimateSkew(tiltedPage(degrees), DPI);
    expect(estimate?.degrees).toBeCloseTo(degrees, 0.7); // within 0.1 degrees
    expect(estimate?.confidence).toBeGreaterThan(5);
  });

  it('measures a page rendered at 150 dpi, averaging it down to 75 first', async () => {
    // Pages are rendered at 300 dpi; the measurement reduces them by averaging blocks of pixels.
    const estimate = await estimateSkew(tiltedPage(-9, 1, 150), 150);
    expect(estimate?.degrees).toBeCloseTo(-9, 0.7);
    expect(estimate?.confidence).toBeGreaterThan(5);
  });

  it('reads RGB the same as gray', async () => {
    expect((await estimateSkew(tiltedPage(-7, 3), DPI))?.degrees).toBeCloseTo(-7, 0.7);
  });

  it('gives no estimate for a blank page', async () => {
    const blank = {
      width: WIDTH,
      height: HEIGHT,
      channels: 1,
      data: new Uint8Array(WIDTH * HEIGHT).fill(255),
    };
    expect(await estimateSkew(blank, DPI)).toBeNull();
  });

  it('has low confidence in specks without lines', async () => {
    let seed = 5;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const data = new Uint8Array(WIDTH * HEIGHT).map(() => (random() < 0.01 ? 0 : 255));
    const estimate = await estimateSkew({ width: WIDTH, height: HEIGHT, channels: 1, data }, DPI);
    expect(estimate?.confidence ?? 0).toBeLessThan(3);
  });
});

describe('renderedPixels', () => {
  it('reads back the RGB pixels of a rendered page image', async () => {
    const image = { width: 3, height: 2, channels: 3, data: new Uint8Array(18).map((_, i) => i) };
    expect(renderedPixels(ppm(image))).toEqual(image);
  });

  it('gives nothing for bytes that are not a rendered page image', () => {
    expect(renderedPixels(new ArrayBuffer(8))).toBeNull();
  });
});

/**
 * A stand-in for Tesseract with its layout limit: reading the page as found (rotateAuto) gives
 * nothing unless the tilt is small; a copy turned by an explicit angle reads.
 */
function fakeWorker(
  autoText: string,
  autoRadians = 0,
  turnedText = 'Crooked scans are read straight',
  turnedConfidence = 90,
) {
  const recognize = vi.fn(
    async (_image: unknown, options: { rotateAuto?: boolean; rotateRadians?: number }) => ({
      data: {
        text: options.rotateAuto ? autoText : turnedText,
        pdf: [1, 2, 3],
        confidence: options.rotateAuto ? 90 : turnedConfidence,
        rotateRadians: options.rotateAuto ? autoRadians : (options.rotateRadians ?? 0),
      },
    }),
  );
  const worker = { setParameters: async () => ({}), recognize, terminate: async () => ({}) };
  return { worker: worker as unknown as TesseractWorker, recognize };
}

describe('recognize on pages Tesseract finds no text on', () => {
  it('reads a steeply tilted page again, straightened by the measured tilt', async () => {
    const { worker, recognize: calls } = fakeWorker('');
    const result = await recognize(worker, ppm(tiltedPage(-9, 3)), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls.mock.calls[1]?.[1]).not.toHaveProperty('rotateAuto');
    expect(result.text).toBe('Crooked scans are read straight');
    expect(result.skew).toBeCloseTo(-9, 0.7);
  });

  it('keeps the empty reading when the turned copy reads as junk', async () => {
    // A texture or drawing whose stripes look like tilted lines: the second reading finds "words"
    // Tesseract itself does not trust, and so does the third, for faint ink (ADR 57), turned the same.
    const { worker, recognize: calls } = fakeWorker('', 0, '~ | ;: -- ff .. ~', 21);
    const result = await recognize(worker, ppm(tiltedPage(-9, 3)), DPI);
    expect(calls).toHaveBeenCalledTimes(3);
    expect(calls.mock.calls[2]?.[1]).toEqual(calls.mock.calls[1]?.[1]);
    expect(result).toMatchObject({ text: '', skew: 0, unreadInk: true });
  });

  it('reads pages with text once', async () => {
    const { worker, recognize: calls } = fakeWorker('A page of ordinary text', 0.05);
    const result = await recognize(worker, ppm(tiltedPage(-9, 3)), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(result.skew).toBeCloseTo((0.05 * 180) / Math.PI, 6);
  });

  it('reads a blank page once', async () => {
    const { worker, recognize: calls } = fakeWorker('');
    const blank = { width: 40, height: 40, channels: 3, data: new Uint8Array(40 * 40 * 3).fill(255) };
    const result = await recognize(worker, ppm(blank), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ text: '', skew: 0, unreadInk: false });
  });

  it('sends no second reading to a worker stopped while the tilt was measured', async () => {
    const { worker, recognize: calls } = fakeWorker('');
    const first = calls.getMockImplementation()!;
    calls.mockImplementationOnce(async (...args) => {
      const result = await first(...args);
      void stopWorker(worker); // the job is cancelled while this page's tilt is being measured
      return result;
    });
    await expect(recognize(worker, ppm(tiltedPage(-9, 3)), DPI)).rejects.toThrow('stopped');
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('does not turn a straight page that came back empty', async () => {
    const { worker, recognize: calls } = fakeWorker('');
    await recognize(worker, ppm(tiltedPage(0, 3)), DPI);
    // Read as found both times: the second reading is the one for faint ink (ADR 57).
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls.mock.calls.map(([, options]) => options)).toEqual(
      Array(2).fill(expect.objectContaining({ rotateAuto: true })),
    );
  });
});
