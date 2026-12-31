// The words Tesseract was unsure of, placed on the page as shown (ADR 68).
import { describe, expect, it, vi } from 'vitest';
import { DOUBTFUL_BELOW, type DoubtfulWord, doubtfulWords, type ReadWord } from '../src/doubtful';
import { recognize, type TesseractWorker } from '../src/engine/tesseract';
import type { Rotation } from '../src/render';

const PAGE = { width: 600, height: 800 };
/** A word on the page as shown, off the middle both ways: 60 x 20 pixels as it reads, centred here. */
const CENTRE = { x: 150, y: 640 };

/** The word as Tesseract gets to see it: the page turned `rotation` clockwise, then straightened. */
function asRead(skew: number, rotation: Rotation, confidence = 10): { word: ReadWord; image: typeof PAGE } {
  const { width, height } = PAGE;
  const [x, y] = {
    0: [CENTRE.x, CENTRE.y],
    90: [height - CENTRE.y, CENTRE.x],
    180: [width - CENTRE.x, height - CENTRE.y],
    270: [CENTRE.y, width - CENTRE.x],
  }[rotation] as [number, number];
  const image = rotation % 180 ? { width: height, height: width } : PAGE;
  // Text tilted counter-clockwise is straightened by turning the copy clockwise around its centre.
  const angle = (skew * Math.PI) / 180;
  const [dx, dy] = [x - image.width / 2, y - image.height / 2];
  const u = image.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
  const v = image.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
  return { word: { text: 'teh', confidence, x0: u - 30, y0: v - 10, x1: u + 30, y1: v + 10 }, image };
}

describe('doubtfulWords', () => {
  it.each([
    [0, 0],
    [4, 0],
    [-9, 0],
    [0, 90],
    [0, 180],
    [0, 270],
    [3, 90],
    [-3, 270],
  ] as [number, Rotation][])('finds the word on the page (tilt %i, turned %i)', (skew, rotation) => {
    const { word, image } = asRead(skew, rotation);
    const [found] = doubtfulWords([word], image, skew, rotation) as [DoubtfulWord];
    const [width, height] = rotation % 180 ? [20, 60] : [60, 20];
    expect((found.x + found.width / 2) * PAGE.width).toBeCloseTo(CENTRE.x);
    expect((found.y + found.height / 2) * PAGE.height).toBeCloseTo(CENTRE.y);
    expect(found.width * PAGE.width).toBeCloseTo(width);
    expect(found.height * PAGE.height).toBeCloseTo(height);
  });

  it('keeps only the words trusted less than the threshold, in reading order', () => {
    const words = [95, 10, DOUBTFUL_BELOW, DOUBTFUL_BELOW - 0.1].map((confidence, i) => ({
      ...asRead(0, 0, confidence).word,
      text: `word${i}`,
    }));
    expect(doubtfulWords(words, PAGE, 0, 0).map(({ text }) => text)).toEqual(['word1', 'word3']);
  });
});

describe('recognize', () => {
  const image = () => {
    const header = new TextEncoder().encode('P6\n100 50\n255\n');
    const bytes = new Uint8Array(header.length + 100 * 50 * 3).fill(255);
    bytes.set(header);
    return bytes.buffer;
  };
  const workerWith = (tsv: string | null) => {
    const data = { text: 'All read teh words', pdf: [1], confidence: 90, rotateRadians: 0, tsv };
    const worker = { setParameters: vi.fn(async () => ({})), recognize: vi.fn(async () => ({ data })) };
    return worker as unknown as TesseractWorker;
  };

  it("takes each word's confidence and place from Tesseract's own list", async () => {
    const tsv = [
      '4\t1\t1\t1\t1\t0\t0\t0\t100\t50\t-1\t', // a line, not a word
      '5\t1\t1\t1\t1\t1\t0\t10\t20\t10\t96.1\tread',
      '5\t1\t1\t1\t1\t2\t40\t10\t20\t10\t31.5\tteh',
      '5\t1\t1\t1\t2\t1\t0\t20\t100\t30\t0\t ', // an empty line is no word to check
    ].join('\n');
    const { doubtful } = await recognize(workerWith(tsv), image(), 200);
    const near = (share: number) => expect.closeTo(share, 6);
    expect(doubtful).toEqual([
      { text: 'teh', confidence: 31.5, x: near(0.4), y: near(0.2), width: near(0.2), height: near(0.2) },
    ]);
  });

  it('has none when Tesseract gives no list', async () => {
    expect((await recognize(workerWith(null), image(), 200)).doubtful).toEqual([]);
  });
});
