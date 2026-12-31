import { describe, expect, it } from 'vitest';
import {
  convertLabel,
  countWords,
  doubtText,
  findAnnouncement,
  findStatusText,
  languageHintText,
  matchCountText,
  nameList,
  pagesReadText,
  pageStatsText,
  unfinishedText,
} from '../src/wording';

const names: Record<string, string> = { eng: 'English', fra: 'French', deu: 'German' };
const name = (code: string) => names[code] ?? code;

describe('convertLabel', () => {
  it('says how many pages, apart from what it does', () => {
    expect(convertLabel(1)).toEqual(['Convert', ' 1 page']);
    expect(convertLabel(1200).join('')).toBe('Convert all 1,200 pages');
  });
});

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

describe('matchCountText', () => {
  it('tells a side without text from a side without matches', () => {
    expect(matchCountText(null)).toBe('No text');
    expect(matchCountText(0)).toBe('No matches');
    expect(matchCountText(1)).toBe('1 match');
    expect(matchCountText(1200)).toBe('1,200 matches');
  });
});

describe('findStatusText', () => {
  const file = { unit: 'page', total: 300, searched: 300, withMatch: 5, position: null } as const;
  it('counts pages while they are read', () => {
    expect(findStatusText({ ...file, searched: 40 })).toBe('Searching... 40 of 300 pages');
    expect(findStatusText({ ...file, total: 1, searched: 0 })).toBe('Searching... 0 of 1 page');
  });
  it('says how many pages have a match, and where the page shown is among them', () => {
    expect(findStatusText(file)).toBe('5 pages with a match');
    expect(findStatusText({ ...file, position: 2 })).toBe('2 of 5 pages with a match');
    expect(findStatusText({ ...file, withMatch: 1, position: 1 })).toBe('1 of 1 page with a match');
    expect(findStatusText({ ...file, withMatch: 0 })).toBe('No pages with a match');
  });
  it('speaks of tried pages after a try', () => {
    const tried = { ...file, unit: 'tried page', total: 3, searched: 3 } as const;
    expect(findStatusText({ ...tried, withMatch: 2, position: 1 })).toBe('1 of 2 tried pages with a match');
    expect(findStatusText({ ...tried, withMatch: 1 })).toBe('1 tried page with a match');
    expect(findStatusText({ ...tried, withMatch: 0 })).toBe('No tried pages with a match');
    expect(findStatusText({ ...tried, searched: 1 })).toBe('Searching... 1 of 3 tried pages');
  });
});

describe('doubtText', () => {
  it('counts the doubtful words, and says which one is looked at (ADR 68)', () => {
    expect(doubtText(null, 1200)).toBe('1,200');
    expect(doubtText(2, 1200)).toBe('3 of 1,200');
  });
});

describe('findAnnouncement', () => {
  const state = { unit: 'page', total: 3, searched: 3, withMatch: 2, position: 1 } as const;
  it('reads the page, both sides and the status', () => {
    expect(findAnnouncement('Page 4', 'No text', '2 matches', state)).toBe(
      'Page 4: original no text, searchable 2 matches. 1 of 2 pages with a match.',
    );
  });
  it('leaves out sides not known yet, and the count while searching', () => {
    expect(findAnnouncement('Page 4', null, null, { ...state, searched: 1 })).toBe('Page 4. Searching.');
    expect(findAnnouncement('Page 4', null, 'No matches', state)).toBe(
      'Page 4: searchable no matches. 1 of 2 pages with a match.',
    );
  });
});

describe('words on a page (ADR 72)', () => {
  it('counts what spaces separate, and not lone marks', () => {
    expect(countWords('in Kansas City at 2:08 a.m.')).toBe(6);
    expect(countWords(' - 7 -\n')).toBe(1);
    expect(countWords('')).toBe(0);
  });
  it('counts words where nothing separates them', () => {
    expect(countWords('\u4eca\u5929\u5929\u6c14\u5f88\u597d')).toBeGreaterThan(1);
  });
  it('says how many are doubtful, if any', () => {
    expect(pageStatsText(384, 23)).toBe('384 words on this page, 23 doubtful (6%)');
    expect(pageStatsText(1000, 1)).toBe('1,000 words on this page, 1 doubtful (<1%)');
    expect(pageStatsText(1, 0)).toBe('1 word on this page');
  });
});
