// Pages that read as next to nothing though they have writing on them (ADR 57): read once more with
// fainter ink taken for ink, and said to have unread ink if that finds nothing either.
import { describe, expect, it, vi } from 'vitest';
import { recognize, stopWorker, type TesseractWorker } from '../src/engine/tesseract';
import type { PixelImage } from '../src/skew';

const DPI = 200;

/**
 * A white page, 600 x 440, with `marks` word-sized blobs of `grey`, eight to a line, the lines 40
 * pixels apart: ink in rows, as print is.
 */
function pageWith(marks: number, grey = 200): PixelImage {
  const [width, height] = [600, 440];
  const data = new Uint8Array(width * height * 3).fill(255);
  for (let i = 0; i < marks; i++) {
    const [x0, y0] = [30 + (i % 8) * 68, 40 + Math.floor(i / 8) * 40];
    for (let y = y0; y < y0 + 12; y++) data.fill(grey, (y * width + x0) * 3, (y * width + x0 + 40) * 3);
  }
  return { width, height, channels: 3, data };
}

/** As many blobs, letter-sized and scattered: no rows, as in a picture. */
function scattered(marks: number, grey = 200): PixelImage {
  const [width, height] = [600, 440];
  const data = new Uint8Array(width * height * 3).fill(255);
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < marks; i++) {
    const [x0, y0] = [Math.floor(random() * 560) + 10, Math.floor(random() * 400) + 10];
    for (let y = y0; y < y0 + 12; y++) data.fill(grey, (y * width + x0) * 3, (y * width + x0 + 8) * 3);
  }
  return { width, height, channels: 3, data };
}

function ppm({ width, height, data }: PixelImage): ArrayBuffer {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const bytes = new Uint8Array(header.length + data.length);
  bytes.set(header);
  bytes.set(data, header.length);
  return bytes.buffer;
}

/**
 * A stand-in for Tesseract on a faint page: with its own setting it reads `plain`, and with fainter
 * ink taken for ink (thresholding_kfactor 0.1) it reads `faint` with confidence `faintConfidence`.
 */
function fakeWorker(faint: string, faintConfidence = 90, plain = '') {
  const parameters: Record<string, string> = {};
  const setParameters = vi.fn(async (values: Record<string, string>) => {
    Object.assign(parameters, values);
    return {};
  });
  const recognize = vi.fn(async () => {
    const takesFaintInk = parameters.thresholding_kfactor === '0.1';
    return {
      data: {
        text: takesFaintInk ? faint : plain,
        pdf: [takesFaintInk ? 2 : 1],
        confidence: takesFaintInk ? faintConfidence : plain ? 90 : 0,
        rotateRadians: 0,
      },
    };
  });
  const worker = { setParameters, recognize, terminate: async () => ({}) } as unknown as TesseractWorker;
  return { worker, recognize, setParameters };
}

const kfactors = (setParameters: ReturnType<typeof fakeWorker>['setParameters']) =>
  setParameters.mock.calls.flatMap(([values]) => values.thresholding_kfactor ?? []);

describe('recognize on a page with faint ink', () => {
  it('reads it again with fainter ink taken for ink, for that reading only', async () => {
    const { worker, recognize: calls, setParameters } = fakeWorker('Pencil notes are read on a second look');
    const result = await recognize(worker, ppm(pageWith(48)), DPI);
    expect(result).toMatchObject({ text: 'Pencil notes are read on a second look', unreadInk: false });
    expect([...result.layerPdf]).toEqual([2]);
    expect(calls).toHaveBeenCalledTimes(2);
    // Back to Tesseract's own setting for the next page.
    expect(kfactors(setParameters)).toEqual(['0.1', '0.34']);
  });

  it('keeps a word or two read the first time unless the second reading has more', async () => {
    const more = fakeWorker('A page number and the faint text above it', 90, '47');
    expect((await recognize(more.worker, ppm(pageWith(48)), DPI)).text).toContain('faint text');
    const same = fakeWorker('47', 90, '47');
    expect([...(await recognize(same.worker, ppm(pageWith(48)), DPI)).layerPdf]).toEqual([1]);
  });

  it('keeps the empty reading when the second is junk, and says the page has unread ink', async () => {
    // Handwriting, a drawing: "words" Tesseract itself does not trust.
    const { worker, recognize: calls } = fakeWorker('~ | ;: -- ff .. ~', 21);
    const result = await recognize(worker, ppm(pageWith(48)), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ text: '', unreadInk: true });
    expect([...result.layerPdf]).toEqual([1]);
  });

  it('does not take a few stray words for the page (a photo, print showing through)', async () => {
    // Short "words" Tesseract trusts as much as real ones: they account for none of the marks.
    const { worker, recognize: calls } = fakeWorker('re rs', 90);
    const result = await recognize(worker, ppm(pageWith(48)), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ text: '', unreadInk: true });
  });

  it('reads a picture again too, but does not say it has unread ink: its marks form no lines', async () => {
    const { worker, recognize: calls } = fakeWorker('', 95);
    const result = await recognize(worker, ppm(scattered(60)), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ text: '', unreadInk: false });
  });

  it('reads a blank page once, and does not flag it', async () => {
    for (const blank of [pageWith(0), pageWith(8)]) {
      // Nothing, or a few marks as punch holes and stains leave.
      const { worker, recognize: calls, setParameters } = fakeWorker('junk words from nothing at all');
      const result = await recognize(worker, ppm(blank), DPI);
      expect(calls).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ text: '', unreadInk: false });
      expect(kfactors(setParameters)).toEqual([]);
    }
  });

  it('does not count ink as faint as show-through for writing', async () => {
    const { worker, recognize: calls } = fakeWorker('junk words from the other side');
    const result = await recognize(worker, ppm(pageWith(48, 238)), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(result.unreadInk).toBe(false);
  });

  it('reads a page with text once', async () => {
    const { worker, recognize: calls } = fakeWorker('never asked for', 90, 'A page of ordinary text');
    const result = await recognize(worker, ppm(pageWith(48, 0)), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ text: 'A page of ordinary text', unreadInk: false });
  });

  it('sends nothing more to a worker stopped during the second reading', async () => {
    const { worker, recognize: calls, setParameters } = fakeWorker('read while the job was cancelled');
    const read = calls.getMockImplementation()!;
    calls.mockImplementationOnce(read).mockImplementationOnce(async () => {
      const result = await read();
      void stopWorker(worker);
      return result;
    });
    await recognize(worker, ppm(pageWith(48)), DPI);
    // Its setting is not put back: tesseract.js turns a call to a stopped worker into an unhandled rejection.
    expect(kfactors(setParameters)).toEqual(['0.1']);
  });
});
