// Pages on which layout analysis went wrong (ADR 65, 68): read again with one grey for ink, then as one
// block of text, each kept only if it is sound, and the block only on a page of one column.
import { describe, expect, it, vi } from 'vitest';
import {
  hasFailed,
  recognize,
  stopWorker,
  type TesseractWorker,
  wordsInOrder,
} from '../src/engine/tesseract';
import { renderedPixels, turnImage } from '../src/render';

const DPI = 200;
const [WIDTH, HEIGHT] = [600, 600];
const COLUMNS = 8;

/** Where word `i` is: eight to a line, the lines 40 pixels apart. */
const place = (i: number) => ({ x: 30 + (i % COLUMNS) * 68, y: 40 + Math.floor(i / COLUMNS) * 40 });

/** A white page with `words` word-sized marks, as a PPM. */
function pageOf(words: number): ArrayBuffer {
  const header = new TextEncoder().encode(`P6\n${WIDTH} ${HEIGHT}\n255\n`);
  const bytes = new Uint8Array(header.length + WIDTH * HEIGHT * 3).fill(255);
  bytes.set(header);
  for (let i = 0; i < words; i++) {
    const { x, y } = place(i);
    for (let row = y; row < y + 12; row++) {
      const start = header.length + (row * WIDTH + x) * 3;
      bytes.fill(20, start, start + 40 * 3);
    }
  }
  return bytes.buffer;
}

/** The words `ids` in that order, each where it is on the page, and lines that came out empty. */
const reading = (ids: number[], { confidence = 90, empty = 0 } = {}) => ({ ids, confidence, empty });
const upTo = (count: number) => Array.from({ length: count }, (_, i) => i);
const all = reading(upTo(96));
/** Half the page dropped, and one line that came out empty to show for it. */
const half = reading(upTo(48), { empty: 1 });
/** The page read down its two columns, not across. */
const byColumn = [...upTo(96).filter((i) => i % COLUMNS < 4), ...upTo(96).filter((i) => i % COLUMNS >= 4)];

/** Whether word 0 is where it belongs: not on a page upside down, where that place is bare. */
function isUpright(image: ArrayBuffer): boolean {
  const { width, data } = renderedPixels(image) as NonNullable<ReturnType<typeof renderedPixels>>;
  const scale = width / WIDTH;
  return (data[3 * (Math.round(46 * scale) * width + Math.round(50 * scale))] ?? 255) < 128;
}

/** The layers of the readings below, to tell which was kept. */
const [FIRST, GREY, BLOCK] = [1, 2, 3];

/**
 * A stand-in for Tesseract: `first` with its usual settings, `grey` with one grey for ink, `block` as one
 * block of text too. With `tilt` (radians) it reads a copy turned straight, and its words are where they
 * are in that copy. An image upside down reads as junk.
 */
function fakeWorker(
  first: ReturnType<typeof reading>,
  grey: ReturnType<typeof reading>,
  block: ReturnType<typeof reading>,
  tilt = 0,
) {
  const parameters: Record<string, string> = { thresholding_method: '2', tessedit_pageseg_mode: '3' };
  /** The settings and the tilt each reading was made with. */
  const settings: Record<string, string>[] = [];
  const angles: (number | undefined)[] = [];
  const setParameters = vi.fn(async (values: Record<string, string>) => {
    Object.assign(parameters, values);
    return {};
  });
  const calls = vi.fn(async (image: ArrayBuffer, options: { rotateRadians?: number }) => {
    settings.push({ ...parameters });
    angles.push(options.rotateRadians);
    if (!isUpright(image) && renderedPixels(image)?.data.some((v) => v < 128))
      return { data: { text: 'x '.repeat(30), pdf: [0], confidence: 30, rotateRadians: 0, tsv: null } };
    const kind =
      parameters.thresholding_method === '2'
        ? FIRST
        : parameters.tessedit_pageseg_mode === '6'
          ? BLOCK
          : GREY;
    const { ids, confidence, empty } = kind === FIRST ? first : kind === GREY ? grey : block;
    const rows = ids.map((i) => {
      const at = place(i);
      const [dx, dy] = [at.x + 20 - WIDTH / 2, at.y + 6 - HEIGHT / 2];
      const x = Math.round(WIDTH / 2 + dx * Math.cos(tilt) - dy * Math.sin(tilt) - 20);
      const y = Math.round(HEIGHT / 2 + dx * Math.sin(tilt) + dy * Math.cos(tilt) - 6);
      return [5, 1, 1, 1, 1, i, x, y, 40, 12, confidence, `word${i}`].join('\t');
    });
    return {
      data: {
        text: ids.map((i) => `word${i}`).join(' '),
        pdf: [kind],
        confidence,
        rotateRadians: options.rotateRadians ?? tilt,
        // The whole page, then the words, then the empty lines Tesseract lists where it dropped some: as
        // large as the page here, so counted as words they would hide everything missed.
        tsv: [
          '1\t1\t0\t0\t0\t0\t0\t0\t600\t600\t-1\t',
          ...rows,
          ...Array.from({ length: empty }, () => '5\t1\t2\t1\t1\t1\t0\t0\t600\t600\t95\t  '),
        ].join('\n'),
      },
    };
  });
  const worker = { setParameters, recognize: calls, terminate: async () => ({}) };
  return { worker: worker as unknown as TesseractWorker, calls, settings, angles, parameters };
}

/** Which reading of a page is kept, after how many. */
async function keptOf(
  first: ReturnType<typeof reading>,
  grey: ReturnType<typeof reading>,
  block: ReturnType<typeof reading>,
  tilt = 0,
  words = 96,
) {
  const { worker, calls } = fakeWorker(first, grey, block, tilt);
  const { layerPdf } = await recognize(worker, pageOf(words), DPI);
  return { kept: layerPdf[0], readings: calls.mock.calls.length };
}

describe('recognize on a page whose lines were dropped or broken up', () => {
  it('reads it with one grey for ink, then as one block, and keeps the block', async () => {
    const { worker, calls, settings, parameters } = fakeWorker(half, all, all);
    const result = await recognize(worker, pageOf(96), DPI);
    expect(result.text).toContain('word95');
    expect([...result.layerPdf]).toEqual([BLOCK]);
    expect(calls).toHaveBeenCalledTimes(3);
    const grey = { thresholding_method: '0', user_defined_dpi: '200' };
    expect(settings[1]).toMatchObject({ ...grey, tessedit_pageseg_mode: '3' });
    expect(settings[2]).toMatchObject({ ...grey, tessedit_pageseg_mode: '6' });
    // Back to the usual settings for the next page.
    expect(parameters).toMatchObject({ thresholding_method: '2', tessedit_pageseg_mode: '3' });
    expect(hasFailed(worker)).toBe(false);
    // Saved results hold no more than the pipeline needs (store.ts).
    expect(result).not.toHaveProperty('words');
    expect(result).not.toHaveProperty('emptyLines');
  });

  it('keeps the reading by columns when the block runs them together', async () => {
    expect(await keptOf(half, reading(byColumn), all)).toEqual({ kept: GREY, readings: 3 });
    // Only the last third of the page in columns: most words are in order all the same.
    const partly = [...upTo(64), ...byColumn.filter((i) => i >= 64)];
    expect(await keptOf(half, reading(partly), all)).toEqual({ kept: GREY, readings: 3 });
    // A few words read differently don't make columns.
    const but4 = reading(upTo(96).filter((i) => i % 24));
    expect(await keptOf(half, all, but4)).toEqual({ kept: BLOCK, readings: 3 });
  });

  it('does not take a later reading that lost writing the one before it had', async () => {
    const most = reading(upTo(80));
    // Everything was read at first, though in broken lines; one grey lost a corner in a shadow.
    expect(await keptOf(reading(upTo(96), { empty: 10 }), most, most)).toEqual({ kept: FIRST, readings: 2 });
    expect(await keptOf(half, all, reading(upTo(88)))).toEqual({ kept: GREY, readings: 3 });
  });

  it('does not take a block that leaves the lines empty', async () => {
    expect(await keptOf(half, all, reading(upTo(96), { empty: 1 }))).toEqual({ kept: GREY, readings: 3 });
  });

  it('does not take a later reading that says nothing of its lines', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(96), { empty: 10 }), all, all);
    const read = calls.getMockImplementation() as NonNullable<ReturnType<typeof calls.getMockImplementation>>;
    calls.mockImplementationOnce(read).mockImplementationOnce(async (image, options) => ({
      data: { ...(await read(image, options)).data, tsv: null } as never,
    }));
    // On a page whose marks can't be counted, or they would tell.
    expect([...(await recognize(worker, pageOf(0), DPI)).layerPdf]).toEqual([FIRST]);
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('reads a turned page again as it was turned, at its full resolution', async () => {
    const { worker, calls, settings } = fakeWorker(half, all, all);
    // Above 225 dpi the quarter turns are tried at half of it.
    const result = await recognize(worker, await turnImage(pageOf(96), 180), 300);
    expect(result.rotation).toBe(180);
    expect([...result.layerPdf]).toEqual([BLOCK]);
    expect(result.text).toContain('word95');
    // As it is, four quick turns, turned, then twice more.
    expect(settings.map((s) => s.user_defined_dpi)).toEqual([
      '300',
      ...Array(4).fill('150'),
      '300',
      '300',
      '300',
    ]);
    expect(calls.mock.calls.slice(-3).every(([image]) => isUpright(image))).toBe(true);
    // Poor, but upright after all: the quick turns leave half the resolution set.
    const upright = fakeWorker({ ...half, confidence: 45 }, all, all);
    expect((await recognize(upright.worker, pageOf(96), 300)).rotation).toBe(0);
    expect(upright.settings.slice(-2).map((s) => s.user_defined_dpi)).toEqual(['300', '300']);
    // A turned page in columns, of which the reading before the block is kept.
    const columns = fakeWorker(half, reading(byColumn), all);
    const kept = await recognize(columns.worker, await turnImage(pageOf(96), 180), 300);
    expect([kept.rotation, ...kept.layerPdf]).toEqual([180, GREY]);
  });

  it('reads a page once when no line came out empty, or next to nothing was missed', async () => {
    expect(await keptOf(reading(upTo(48)), all, all)).toEqual({ kept: FIRST, readings: 1 });
    expect(await keptOf(reading(upTo(90), { empty: 9 }), all, all)).toEqual({ kept: FIRST, readings: 1 });
    // A page of a word or two is not one with broken lines.
    expect(await keptOf(reading([0, 1], { empty: 10 }), all, all, 0, 2)).toEqual({
      kept: FIRST,
      readings: 1,
    });
  });

  it('reads it again for many empty lines alone: every word may be there, in the wrong order', async () => {
    const across = reading(upTo(96), { empty: 10 });
    expect(await keptOf(across, reading(byColumn), all)).toEqual({ kept: GREY, readings: 3 });
  });

  it('stops at a second reading that leaves over half the empty lines', async () => {
    const [first, still] = [reading(upTo(48), { empty: 5 }), reading(upTo(96), { empty: 3 })];
    expect(await keptOf(first, still, all)).toEqual({ kept: FIRST, readings: 2 });
  });

  it('stops at a second reading that lost words, as one grey does in a shadow', async () => {
    const first = reading(upTo(96), { empty: 10 });
    // On a page whose marks can't be counted, as on a halftone, the words alone tell.
    expect(await keptOf(first, reading(upTo(71)), all, 0, 0)).toEqual({ kept: FIRST, readings: 2 });
    expect(await keptOf(first, reading(upTo(72)), all, 0, 0)).toEqual({ kept: BLOCK, readings: 3 });
  });

  it('stops at a second reading Tesseract trusts clearly less', async () => {
    const junk = reading(upTo(96), { confidence: 84 });
    expect(await keptOf(half, junk, all)).toEqual({ kept: FIRST, readings: 2 });
    // Lines found on a smeared page cost a little too.
    // Below 50 it is not trusted at all, however poor the first.
    const [poor, worse] = [{ ...half, confidence: 52 }, reading(upTo(96), { confidence: 49 })];
    expect(await keptOf(poor, worse, all)).toEqual({ kept: FIRST, readings: 2 });
    const found = reading(upTo(96), { confidence: 86 });
    expect(await keptOf(half, found, found)).toEqual({ kept: BLOCK, readings: 3 });
  });

  it('does not keep a block trusted clearly less: junk read from a picture', async () => {
    const junk = reading(upTo(96), { confidence: 79 });
    expect(await keptOf(half, all, junk)).toEqual({ kept: GREY, readings: 3 });
  });

  it('takes ink beside a word for part of it, as the dots of Nastaliq are', async () => {
    // Every word was read; under each, a mark 4 pixels tall lies outside its box.
    const image = pageOf(96);
    const pixels = new Uint8Array(image);
    const header = pixels.length - WIDTH * HEIGHT * 3;
    for (let i = 0; i < 96; i++) {
      const { x, y } = place(i);
      for (let row = y + 13; row < y + 19; row++) {
        const start = header + (row * WIDTH + x + 10) * 3;
        pixels.fill(20, start, start + 8 * 3);
      }
    }
    const { worker, calls } = fakeWorker(reading(upTo(96), { empty: 1 }), all, all);
    await recognize(worker, image, DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('does not read again a page without word positions', async () => {
    const { worker, calls } = fakeWorker(half, all, all);
    const read = calls.getMockImplementation() as NonNullable<ReturnType<typeof calls.getMockImplementation>>;
    calls.mockImplementation(async (image, options) => ({
      data: { ...(await read(image, options)).data, tsv: null } as never,
    }));
    await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('takes a line missed on a dense page for next to nothing', async () => {
    // 24 lines of 28 marks, the last line not read: 28 marks, but under a twentieth of them.
    const image = pageOf(0);
    const pixels = new Uint8Array(image);
    const header = pixels.length - WIDTH * HEIGHT * 3;
    const line = (i: number) => 20 + i * 22;
    for (let i = 0; i < 24 * 28; i++)
      for (let row = 0; row < 10; row++) {
        const start = header + ((line(Math.floor(i / 28)) + row) * WIDTH + 20 + (i % 28) * 20) * 3;
        pixels.fill(20, start, start + 12 * 3);
      }
    const { worker, calls } = fakeWorker(half, all, all);
    const rows = upTo(23).map((i) => `5\t1\t1\t1\t1\t${i}\t20\t${line(i)}\t560\t10\t90\tline${i}`);
    const data = { text: upTo(23).join(' '), pdf: [FIRST], confidence: 90, rotateRadians: 0 };
    const empty = '5\t1\t2\t1\t1\t1\t0\t0\t600\t600\t95\t  ';
    calls.mockImplementationOnce(async () => ({ data: { ...data, tsv: [...rows, empty].join('\n') } }));
    await recognize(worker, image, DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('finds the words of a tilted page where they are on the page', async () => {
    const tilt = (3 * Math.PI) / 180;
    const whole = reading(upTo(96), { empty: 1 });
    expect(await keptOf(whole, all, all, tilt)).toEqual({ kept: FIRST, readings: 1 });
    expect(await keptOf(half, all, all, tilt)).toEqual({ kept: BLOCK, readings: 3 });
    // Straightened each time by the tilt measured first, and the layer turned back by it.
    const { worker, angles } = fakeWorker(half, all, all, tilt);
    expect((await recognize(worker, pageOf(96), DPI)).skew).toBeCloseTo(3);
    expect(angles).toEqual([undefined, expect.closeTo(tilt), expect.closeTo(tilt)]);
  });

  it('ends without another call to a worker stopped during a later reading', async () => {
    for (const before of [1, 2]) {
      const { worker, calls, parameters } = fakeWorker(half, all, all);
      const read = calls.getMockImplementation() as never;
      for (let i = 0; i < before; i++) calls.mockImplementationOnce(read);
      calls.mockImplementationOnce(async () => {
        void stopWorker(worker);
        throw new Error('terminated');
      });
      await expect(recognize(worker, pageOf(96), DPI)).rejects.toThrow('terminated');
      expect(calls).toHaveBeenCalledTimes(before + 1);
      expect(parameters.thresholding_method).toBe('0'); // not set back: that would be a call
    }
  });

  it('keeps the best reading so far, and the usual settings, when a later one fails', async () => {
    for (const [good, kept] of [
      [1, FIRST],
      [2, GREY],
    ] as const) {
      const { worker, calls, parameters } = fakeWorker(half, all, all);
      const read = calls.getMockImplementation();
      for (let i = 0; i < good; i++) calls.mockImplementationOnce(read as never);
      calls.mockRejectedValueOnce(new Error('out of memory'));
      expect([...(await recognize(worker, pageOf(96), DPI)).layerPdf]).toEqual([kept]);
      expect(parameters).toMatchObject({ thresholding_method: '2', tessedit_pageseg_mode: '3' });
      expect(hasFailed(worker)).toBe(true); // the pipeline replaces it before the next page
    }
  });
});

describe('wordsInOrder', () => {
  it('is the share of the first text found in the second, in order', () => {
    expect(wordsInOrder('a b c d', 'a x b c y d')).toBe(1);
    expect(wordsInOrder('a b c d', 'c d a b')).toBe(0.5);
    expect(wordsInOrder('a b', '')).toBe(0);
    expect(wordsInOrder('', 'a b')).toBe(1);
  });
});
