import { describe, expect, it } from 'vitest';
import { type Extent, fittingFont, inkExtents, type Measure, splitLine } from '../src/letters';

/** Letters as wide as in print, roughly, or all the same in a monospaced font. */
const measure: Measure = (text, family) =>
  [...text].reduce((sum, letter) => {
    if (family === 'monospace') return sum + 0.6;
    return (
      sum + (/[il.,']/.test(letter) ? 0.28 : /[mwMW]/.test(letter) ? 0.8 : family === 'serif' ? 0.48 : 0.56)
    );
  }, 0);

describe('inkExtents', () => {
  it('joins columns of ink over narrow gaps only', () => {
    expect(inkExtents([0, 1, 1, 0, 1, 0, 0, 0, 1], 1)).toEqual([
      [1, 5],
      [8, 9],
    ]);
    expect(inkExtents([0, 0, 0])).toEqual([]);
  });
});

describe('splitLine', () => {
  const natural = ['to', 'him,', 'and'].map((word) => measure(word, 'serif'));

  it('finds each word, also where its letters stand apart', () => {
    // "to", then "him," in two pieces, then "and", at a size of 20.
    const ink: Extent[] = [
      [0, 19],
      [26, 40],
      [42, 62],
      [72, 101],
    ];
    expect(splitLine(ink, natural)).toEqual([
      [0, 19],
      [26, 62],
      [72, 101],
    ]);
  });

  it('gives up on ink that is not those words', () => {
    expect(splitLine([[0, 200]], natural)).toBeNull();
    const picture: Extent[] = [
      [0, 2],
      [100, 102],
      [104, 300],
    ];
    expect(splitLine(picture, natural)).toBeNull();
  });
});

describe('fittingFont', () => {
  const words = ['overpowered', 'him,', 'will', 'moment', 'short'];
  const printed = (family: string, size: number) =>
    words.map((text) => ({ text, width: measure(text, family) * size }));

  it('tells printed text from typewritten text by the widths of its words', () => {
    expect(fittingFont(printed('serif', 1), measure).family).not.toBe('monospace');
    expect(fittingFont(printed('monospace', 1), measure).family).toBe('monospace');
  });

  it('tells how large the print is for the size the text is set in', () => {
    expect(fittingFont(printed('serif', 0.55), measure).size).toBeCloseTo(0.55);
  });

  it('leaves text with no whole words as it is', () => {
    expect(fittingFont([{ text: 'a', width: 3 }], measure)).toEqual({ family: 'monospace', size: 1 });
  });
});
