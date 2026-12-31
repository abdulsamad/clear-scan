import type { OcrResult } from '@clearscan/core';
import { describe, expect, it } from 'vitest';
import { parseEvent } from '../../../functions/api/event';
import { LOW_CONFIDENCE } from '../src/confidence';
import { summarize } from '../src/summary';
import { linkedFrom, pageShares, shareOf, usageEvent } from '../src/usage';

type ResultPage = OcrResult['pages'][number];

const page = (text: string, confidence: number | null, extra: Partial<ResultPage> = {}): ResultPage => ({
  text,
  confidence,
  ocr: true,
  skew: 0,
  rotation: 0,
  failed: false,
  unreadInk: false,
  doubtful: [],
  ...extra,
});
const good = page('Read well', 90);
const low = page('Garbled', LOW_CONFIDENCE - 1);
const blank = page('  \n', 95);
const unread = page('', 95, { unreadInk: true });
const kept = page('Real text', null, { ocr: false });
const failed = page('', null, { ocr: false, failed: true });
const times = (count: number, one: ResultPage) => Array.from({ length: count }, () => one);

describe('shareOf', () => {
  it('puts a share in one of four steps: none, under 10%, under 50%, half or more', () => {
    expect(shareOf(0, 40)).toBe(0);
    expect(shareOf(1, 1000)).toBe(1);
    expect(shareOf(9, 100)).toBe(1);
    expect(shareOf(10, 100)).toBe(2); // 10% itself is no longer "under 10%"
    expect(shareOf(49, 100)).toBe(2);
    expect(shareOf(50, 100)).toBe(3); // nor half "under 50%"
    expect(shareOf(1, 2)).toBe(3);
    expect(shareOf(7, 7)).toBe(3);
  });

  it('has a step of its own for nothing to measure, apart from none', () => {
    expect(shareOf(0, 0)).toBe(4);
    expect(shareOf(0, 1)).toBe(0);
  });
});

describe('pageShares', () => {
  it('measures low pages against the pages text was found on, as the summary does', () => {
    // 1 low of 20 read (5%), beside pages that say nothing about how reading went.
    const pages = [...times(19, good), low, ...times(30, blank), ...times(5, kept), failed];
    expect(pageShares(pages).low).toBe(1);
    const summary = summarize(
      { pdf: new Uint8Array(1), pages, restoredPages: 0 },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
    expect(shareOf(summary.lowPages.length, summary.read)).toBe(1);
    expect(pageShares([good, low]).low).toBe(3);
    expect(pageShares([low, ...times(3, good)]).low).toBe(2);
    expect(pageShares([page('Edge', LOW_CONFIDENCE)]).low).toBe(0); // the limit itself is not low
  });

  it('measures pages without text against the pages put through OCR', () => {
    expect(pageShares([good, blank]).blank).toBe(3);
    expect(pageShares([...times(9, good), blank]).blank).toBe(2);
    expect(pageShares([...times(10, good), blank]).blank).toBe(1);
    // Kept and failed pages were not read: they are in neither share.
    expect(pageShares([...times(40, kept), ...times(4, failed), good, blank])).toEqual({ low: 0, blank: 3 });
  });

  it('counts a page with marks nobody could read as one without text (ADR 57)', () => {
    expect(pageShares([good, unread]).blank).toBe(3);
    expect(pageShares([...times(10, good), unread])).toEqual(pageShares([...times(10, good), blank]));
    // The same pages the summary calls blank, flagged or not.
    const pages = [good, blank, unread, unread];
    const summary = summarize(
      { pdf: new Uint8Array(1), pages, restoredPages: 0 },
      { inputBytes: 1, elapsedMs: 1, workMs: 1, languages: [] },
    );
    expect(pageShares(pages).blank).toBe(shareOf(summary.blank, summary.read + summary.blank));
  });

  it('has nothing to measure when no page was put through OCR, rather than none of both', () => {
    expect(pageShares([kept, kept, failed])).toEqual({ low: 4, blank: 4 });
    expect(pageShares([])).toEqual({ low: 4, blank: 4 });
  });

  it('has no low share to measure when no text was found on any page', () => {
    expect(pageShares([blank, unread, kept])).toEqual({ low: 4, blank: 3 });
  });
});

describe('linkedFrom', () => {
  it("names our own site from a link's utm_source", () => {
    expect(linkedFrom('?utm_source=polychat&utm_medium=referral')).toBe('polychat');
    expect(linkedFrom('?lang=hin&utm_source=polychat')).toBe('polychat');
  });

  it('ignores every other address, so nothing from it is sent', () => {
    for (const search of ['', '?utm_source=', '?utm_source=newsletter', '?utm_source=polychat-user-42'])
      expect(linkedFrom(search), search).toBeUndefined();
  });
});

describe('usageEvent', () => {
  const facts = { fileBytes: 12_345_678, pages: 31, languages: 2, again: false, tried: true };

  it('rounds everything it holds, and the server takes it', () => {
    const event = usageEvent('done', { ...facts, result: [good, low, blank] });
    expect(event).toEqual({
      outcome: 'done',
      megabytes: 12,
      pages: 40,
      languages: 2,
      again: 0,
      tried: 1,
      low: 3,
      blank: 2,
    });
    expect(parseEvent(JSON.stringify(event))).toEqual(event);
  });

  it('is taken by the server when there was nothing to measure', () => {
    const event = usageEvent('done', { ...facts, result: [kept, kept] });
    expect(event).toMatchObject({ low: 4, blank: 4 });
    expect(parseEvent(JSON.stringify(event))).toEqual(event);
  });

  it('says nothing of how pages read for a job that did not finish', () => {
    for (const outcome of ['failed', 'cancelled'] as const) {
      const event = usageEvent(outcome, { ...facts, pages: 0, again: true, tried: false });
      expect(event).toEqual({ outcome, megabytes: 12, pages: 0, languages: 2, again: 1, tried: 0 });
      expect(parseEvent(JSON.stringify(event))).toEqual(event);
    }
    // Even if a result is passed by mistake.
    expect(usageEvent('cancelled', { ...facts, result: [low] })).not.toHaveProperty('low');
  });

  it('names the site that linked here, whatever became of the job, and the server takes it', () => {
    for (const outcome of ['done', 'failed', 'cancelled'] as const) {
      const event = usageEvent(outcome, { ...facts, result: [good] }, 'polychat');
      expect(event.from).toBe('polychat');
      expect(parseEvent(JSON.stringify(event))).toEqual(event);
    }
    expect(usageEvent('done', { ...facts, result: [good] })).not.toHaveProperty('from');
  });

  it('holds only numbers and the outcome, whatever the pages say', () => {
    const event = usageEvent('done', { ...facts, result: [page('Private words of a contract', 12)] });
    expect(JSON.stringify(event)).not.toMatch(/Private|contract/);
    for (const [key, value] of Object.entries(event))
      if (key !== 'outcome') expect(typeof value, key).toBe('number');
  });
});
