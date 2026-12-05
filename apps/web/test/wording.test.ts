import { describe, expect, it } from 'vitest';
import { languageHintText, nameList, pagesReadText, unfinishedText } from '../src/wording';

const names: Record<string, string> = { eng: 'English', fra: 'French', deu: 'German' };
const name = (code: string) => names[code] ?? code;

describe('nameList', () => {
  it('lists names as a sentence does', () => {
    expect(nameList([])).toBe('');
    expect(nameList(['English'])).toBe('English');
    expect(nameList(['English', 'French'])).toBe('English and French');
    expect(nameList(['English', 'French', 'German'])).toBe('English, French and German');
    expect(nameList(['English', 'French'], 'or')).toBe('English or French');
  });
});

describe('languageHintText', () => {
  it('names the languages the file was read with', () => {
    expect(languageHintText(['English'])).toBe(
      "Most pages read with low confidence. If the text isn't in English, change the language and convert again.",
    );
    expect(languageHintText(['English', 'French'])).toContain("isn't in English or French,");
  });
  it('says to try again after a try', () => {
    expect(languageHintText(['English'], 'try')).toMatch(/change the language and try again\.$/);
  });
});

describe('pagesReadText', () => {
  it('says how many of the pages were read', () => {
    expect(pagesReadText({ pagesSaved: 340, pages: 1200 })).toBe('340 of 1,200 pages read');
    expect(pagesReadText({ pagesSaved: 1, pages: 2 })).toBe('1 of 2 pages read');
  });
  it('says all of them when every page was', () => {
    expect(pagesReadText({ pagesSaved: 1200, pages: 1200 })).toBe('all 1,200 pages read');
    expect(pagesReadText({ pagesSaved: 1, pages: 1 })).toBe('all 1 page read');
  });
  it('says only how many when the total is not known (or makes no sense)', () => {
    expect(pagesReadText({ pagesSaved: 340 })).toBe('340 pages read');
    expect(pagesReadText({ pagesSaved: 1 })).toBe('1 page read');
    expect(pagesReadText({ pagesSaved: 5, pages: 3 })).toBe('5 pages read');
  });
});

describe('unfinishedText', () => {
  it('puts the name before the pages read', () => {
    expect(unfinishedText({ name: 'report.pdf', pagesSaved: 340, pages: 1200 }, ['eng'], name, false)).toBe(
      'report.pdf - 340 of 1,200 pages read',
    );
  });
  it('calls a file saved before names were kept "A file"', () => {
    expect(unfinishedText({ pagesSaved: 340 }, ['eng'], name, false)).toBe('A file - 340 pages read');
  });
  it('adds how to continue when it was read in other languages than the ones chosen', () => {
    const row = { name: 'a.pdf', pagesSaved: 2, pages: 9, languages: ['fra'] };
    expect(unfinishedText(row, ['eng'], name, false)).toBe(
      'a.pdf - 2 of 9 pages read - read in French; switch to French to continue',
    );
    expect(unfinishedText({ ...row, languages: ['eng', 'fra'] }, ['eng'], name, false)).toContain(
      'read in English and French; switch to English and French to continue',
    );
  });
  it('adds nothing when the languages match, or were not kept', () => {
    const row = { name: 'a.pdf', pagesSaved: 2, pages: 9 };
    expect(unfinishedText({ ...row, languages: ['eng', 'fra'] }, ['eng', 'fra'], name, false)).toBe(
      'a.pdf - 2 of 9 pages read',
    );
    expect(unfinishedText(row, ['fra'], name, false)).toBe('a.pdf - 2 of 9 pages read');
  });
  it('adds how to continue when it was read with "Re-read pages" set otherwise', () => {
    const row = { name: 'a.pdf', pagesSaved: 2, pages: 9, languages: ['eng'], force: true };
    expect(unfinishedText(row, ['eng'], name, false)).toBe(
      'a.pdf - 2 of 9 pages read - turn on "Re-read pages that already have real text" to continue',
    );
    expect(unfinishedText(row, ['eng'], name, true)).toBe('a.pdf - 2 of 9 pages read');
    expect(unfinishedText({ ...row, force: false, languages: ['fra'] }, ['eng'], name, true)).toBe(
      'a.pdf - 2 of 9 pages read - read in French; switch to French and turn off "Re-read pages that already have real text" to continue',
    );
  });
});
