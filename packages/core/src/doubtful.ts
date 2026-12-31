// The words Tesseract was unsure of, and where they are on the page (ADR 68): the likeliest mistakes, for
// someone to check against the scan.

import type { Rotation } from './render';

/** A word as Tesseract read it, in pixels of the image it read: turned and straightened. */
export interface ReadWord {
  text: string;
  /** How sure Tesseract is of the word, 0-100. */
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * A word to check, and its box on the page as shown, in shares of the page's width and height from its top
 * left. On a page whose text is tilted (`skew`) the box is turned by as much around its own centre.
 */
export interface DoubtfulWord {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Words Tesseract trusts less than this are doubtful. Measured (ADR 68): on real scans 68% of them were
 * read wrong, and they are 67% of the words read wrong. At 60 those are 75% and 47%, at 90 60% and 82%.
 */
export const DOUBTFUL_BELOW = 80;

/** The doubtful ones of `words`, read from an image of this size after these turns, in reading order. */
export function doubtfulWords(
  words: readonly ReadWord[],
  image: { width: number; height: number },
  skew: number,
  rotation: Rotation,
): DoubtfulWord[] {
  const angle = (skew * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return words
    .filter(({ confidence }) => confidence < DOUBTFUL_BELOW)
    .map(({ text, confidence, x0, y0, x1, y1 }) => {
      // The word's centre, from the middle of the page, tilted back with the text.
      const [u, v] = [(x0 + x1 - image.width) / 2, (y0 + y1 - image.height) / 2];
      const across = 0.5 + (u * cos + v * sin) / image.width;
      const down = 0.5 + (v * cos - u * sin) / image.height;
      const [wide, high] = [(x1 - x0) / image.width, (y1 - y0) / image.height];
      // Then the image's quarter turn, clockwise, undone.
      const [cx, cy] = {
        0: [across, down],
        90: [down, 1 - across],
        180: [1 - across, 1 - down],
        270: [1 - down, across],
      }[rotation] as [number, number];
      const [width, height] = rotation % 180 === 0 ? [wide, high] : [high, wide];
      return { text, confidence, x: cx - width / 2, y: cy - height / 2, width, height };
    });
}
