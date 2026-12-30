// Pages on which layout analysis dropped lines (ADR 65): read once more as one block of text, and that
// reading kept only if it has the missing writing and the first reading's words in their order.
import { describe, expect, it, vi } from 'vitest';
import {
  hasFailed,
  recognize,
  stopWorker,
  type TesseractWorker,
  wordsInOrder,
} from '../src/engine/tesseract';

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

/** The words `ids` in that order, each where it is on the page. */
const reading = (ids: number[], confidence = 90) => ({ ids, confidence });
const upTo = (count: number, from = 0) => Array.from({ length: count - from }, (_, i) => from + i);

/**
 * A stand-in for Tesseract: `auto` with its own layout analysis, `block` for one block of text. With `tilt`
 * (radians) it reads a copy turned straight, and its words are where they are in that copy.
 */
function fakeWorker(auto: ReturnType<typeof reading>, block: ReturnType<typeof reading>, tilt = 0) {
  const parameters: Record<string, string> = {};
  /** The settings each reading was made with. */
  const settings: Record<string, string>[] = [];
  const setParameters = vi.fn(async (values: Record<string, string>) => {
    Object.assign(parameters, values);
    return {};
  });
  const calls = vi.fn(async () => {
    settings.push({ ...parameters });
    const asBlock = parameters.tessedit_pageseg_mode === '6';
    const { ids, confidence } = asBlock ? block : auto;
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
        pdf: [asBlock ? 2 : 1],
        confidence,
        rotateRadians: tilt,
        // The whole page, then the words, then the empty line Tesseract lists where it dropped some: as
        // large as the page here, so counted as a word it would hide everything missed.
        tsv: [
          '1\t1\t0\t0\t0\t0\t0\t0\t600\t600\t-1\t',
          ...rows,
          '5\t1\t2\t1\t1\t1\t0\t0\t600\t600\t95\t  ',
        ].join('\n'),
      },
    };
  });
  const worker = { setParameters, recognize: calls, terminate: async () => ({}) };
  const modes = () => setParameters.mock.calls.flatMap(([values]) => values.tessedit_pageseg_mode ?? []);
  return { worker: worker as unknown as TesseractWorker, calls, modes, settings };
}

describe('recognize on a page with lines missed', () => {
  it('reads it again as one block, and keeps that reading', async () => {
    const { worker, calls, modes, settings } = fakeWorker(reading(upTo(48)), reading(upTo(96)));
    const result = await recognize(worker, pageOf(96), DPI);
    expect(result.text).toContain('word95');
    expect([...result.layerPdf]).toEqual([2]);
    expect(calls).toHaveBeenCalledTimes(2);
    // Back to automatic layout for the next page.
    expect(modes()).toEqual(['6', '3']);
    expect(settings[1]).toMatchObject({ tessedit_pageseg_mode: '6', user_defined_dpi: '200' });
    expect(hasFailed(worker)).toBe(false);
    // Saved results hold no more than the pipeline needs (store.ts).
    expect(result).not.toHaveProperty('words');
  });

  it('reads a page once when next to nothing was missed', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(90)), reading(upTo(96)));
    await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('keeps the first reading when the block has as little of the writing', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(48)), reading(upTo(60)));
    const result = await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect([...result.layerPdf]).toEqual([1]);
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
    const { worker, calls } = fakeWorker(reading(upTo(96)), reading(upTo(96)));
    await recognize(worker, image, DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('does not read again a page without word positions', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(48)), reading(upTo(96)));
    const read = calls.getMockImplementation() as () => Promise<{ data: object }>;
    calls.mockImplementation((async () => ({ data: { ...(await read()).data, tsv: null } })) as never);
    await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('does not read again a page where no line came out empty', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(48)), reading(upTo(96)));
    const read = calls.getMockImplementation() as () => Promise<{ data: { tsv: string } }>;
    calls.mockImplementation((async () => {
      const { data } = await read();
      return { data: { ...data, tsv: data.tsv.split('\n').slice(0, -1).join('\n') } };
    }) as never);
    await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('keeps the first reading when the block runs columns together', async () => {
    // Read column by column first, then straight across both.
    const left = upTo(96).filter((i) => i % COLUMNS < 4);
    const right = upTo(96).filter((i) => i % COLUMNS >= 4);
    const { worker, calls } = fakeWorker(
      reading([...left.slice(0, 26), ...right.slice(0, 26)]),
      reading(upTo(96)),
    );
    const result = await recognize(worker, pageOf(96), DPI);
    expect(calls).toHaveBeenCalledTimes(2);
    expect([...result.layerPdf]).toEqual([1]);
  });

  it('keeps the first reading when Tesseract does not trust the block', async () => {
    const { worker } = fakeWorker(reading(upTo(48)), reading(upTo(96), 30));
    expect([...(await recognize(worker, pageOf(96), DPI)).layerPdf]).toEqual([1]);
  });

  it('keeps the first reading when the block is trusted clearly less: junk read from a picture', async () => {
    const { worker, calls } = fakeWorker(reading(upTo(48), 95), reading(upTo(96), 79));
    expect([...(await recognize(worker, pageOf(96), DPI)).layerPdf]).toEqual([1]);
    expect(calls).toHaveBeenCalledTimes(2);
    // Lines found on a smeared page cost a little too.
    const smeared = fakeWorker(reading(upTo(48), 80), reading(upTo(96), 76));
    expect([...(await recognize(smeared.worker, pageOf(96), DPI)).layerPdf]).toEqual([2]);
  });

  it('finds the words of a tilted page where they are on the page', async () => {
    const tilt = (3 * Math.PI) / 180;
    const whole = fakeWorker(reading(upTo(96)), reading(upTo(96)), tilt);
    await recognize(whole.worker, pageOf(96), DPI);
    expect(whole.calls).toHaveBeenCalledTimes(1); // nothing missed
    const half = fakeWorker(reading(upTo(48)), reading(upTo(96)), tilt);
    expect([...(await recognize(half.worker, pageOf(96), DPI)).layerPdf]).toEqual([2]);
  });

  it('ends without another call to a worker stopped during the second reading', async () => {
    const { worker, calls, modes } = fakeWorker(reading(upTo(48)), reading(upTo(96)));
    const first = calls.getMockImplementation();
    calls.mockImplementationOnce(first as never).mockImplementationOnce(async () => {
      void stopWorker(worker);
      throw new Error('terminated');
    });
    await expect(recognize(worker, pageOf(96), DPI)).rejects.toThrow('terminated');
    expect(modes()).toEqual(['6']);
  });

  it('keeps the first reading, and automatic layout, when the second one fails', async () => {
    const { worker, calls, modes } = fakeWorker(reading(upTo(48)), reading(upTo(96)));
    const first = calls.getMockImplementation();
    calls.mockImplementationOnce(first as never).mockRejectedValueOnce(new Error('out of memory'));
    expect([...(await recognize(worker, pageOf(96), DPI)).layerPdf]).toEqual([1]);
    expect(modes()).toEqual(['6', '3']);
    expect(hasFailed(worker)).toBe(true); // the pipeline replaces it before the next page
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
