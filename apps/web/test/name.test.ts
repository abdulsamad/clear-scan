import { describe, expect, it } from 'vitest';
import { splitName } from '../src/name';

describe('splitName', () => {
  it('keeps the end of a long name whole, from the start of a word', () => {
    expect(splitName('Q3 Board Deck (revised) v12 [approved by legal] FINAL.pdf')).toEqual([
      'Q3 Board Deck (revised) v12 [approved by legal] ',
      'FINAL.pdf',
    ]);
    expect(splitName('statement_northwind-holdings_2025-09.pdf')).toEqual([
      'statement_northwind-holdings_',
      '2025-09.pdf',
    ]);
  });
  it('keeps a bracket with what it opens', () => {
    expect(splitName('Statement of account (2025) v2.pdf')[1]).toBe('(2025) v2.pdf');
  });
  it('leaves a short name in one piece', () => {
    expect(splitName('J.pdf')).toEqual(['J.pdf', '']);
    expect(splitName('')).toEqual(['', '']);
  });
  it('keeps how many images there are', () => {
    expect(splitName('IMG_20250914_183022.JPG and 1,023 more images')).toEqual([
      'IMG_20250914_183022.JPG',
      ' and 1,023 more images',
    ]);
  });
  it('never cuts inside a character', () => {
    const name = `${'x'.repeat(20)}${'e\u0301'.repeat(12)}`;
    const [start, end] = splitName(name);
    expect(start + end).toBe(name);
    expect(end).toBe('e\u0301'.repeat(10));
  });
});
