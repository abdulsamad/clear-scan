// English , ; ? read in Arabic text become the Arabic marks (ADR 81).
import { describe, expect, it } from 'vitest';
import { usesArabicMarks, withArabicMarks } from '../src/engine/arabic';

const SALAM = '\u0633\u0644\u0627\u0645';
const PERSIAN = '\u06AF\u0641\u062A\u06CC'; // with the Persian letters gaf and yeh

describe('withArabicMarks', () => {
  it.each([
    ['a comma', `${SALAM}, ${SALAM}`, `${SALAM}\u060C ${SALAM}`],
    ['a semicolon', `${SALAM};`, `${SALAM}\u061B`],
    ['a question mark', `${SALAM}?`, `${SALAM}\u061F`],
    ['a mark after a vowel mark', `${SALAM}\u064C,`, `${SALAM}\u064C\u060C`],
    ['a mark after a superscript alef', `${SALAM}\u0670?`, `${SALAM}\u0670\u061F`],
    ['a mark after Persian letters', `${PERSIAN}?`, `${PERSIAN}\u061F`],
    ['a mark before a number that is a word of its own', `${SALAM}, 2020`, `${SALAM}\u060C 2020`],
    ['a mark after an invisible directional mark', `${SALAM}\u200F,`, `${SALAM}\u200F\u060C`],
    ['only the Arabic part of mixed text', `Hello, ${SALAM}, OK?`, `Hello, ${SALAM}\u060C OK?`],
  ])('replaces %s', (_, read, corrected) => {
    expect(withArabicMarks(read)).toBe(corrected);
  });

  it.each([
    ['English text', 'Well, yes; is it?'],
    ['Hebrew text', '\u05E9\u05DC\u05D5\u05DD, \u05E2\u05D5\u05DC\u05DD?'],
    ['numbers', '1,000 \u0661,\u0662 \u06F1,\u06F2'],
    ['a mark with a digit after it', `${SALAM},5 ${SALAM},\u0665 ${SALAM},\u200E5`],
    ['a mark that stands alone', `${SALAM} , ${SALAM}`],
    ['a URL with Arabic letters', `https://example.com/${SALAM}?q=${SALAM},x`],
    ['a URL without its scheme', `example.com/${SALAM}?q=1 www.${SALAM}.com/${SALAM};a`],
    ['a URL in Arabic letters alone', `${SALAM}.${SALAM}/${SALAM}?q=${SALAM}`],
    ['the end of a URL that began on the line above', `/wiki/${SALAM}?action=edit ${SALAM}?page-id=5`],
    ['an e-mail address', `${SALAM}?@example.com`],
    ['marks that are Arabic already', `${SALAM}\u060C ${SALAM}\u061B ${SALAM}\u061F`],
  ])('leaves %s', (_, read) => {
    expect(withArabicMarks(read)).toBe(read);
  });
});

it('is for Arabic, Persian and Urdu, alone or with another language', () => {
  expect(usesArabicMarks(['ara'])).toBe(true);
  expect(usesArabicMarks(['eng', 'fas'])).toBe(true);
  expect(usesArabicMarks(['urd'])).toBe(true);
  expect(usesArabicMarks(['eng', 'heb'])).toBe(false);
});
