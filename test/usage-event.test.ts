import { describe, expect, it, vi } from 'vitest';
import { onRequest, onRequestPost, parseEvent } from '../functions/api/event.ts';

/** What a page cached before the newer fields existed sends: still accepted. */
const old = { outcome: 'done', megabytes: 12, pages: 40, languages: 1 };
/** What a job that didn't finish sends now, and what a finished one does. */
const stopped = { ...old, outcome: 'cancelled', again: 0, tried: 1 };
const valid = { ...old, again: 0, tried: 1, low: 2, blank: 0 };

function post(body: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  return new Request('https://example.test/api/event', { method: 'POST', body, headers });
}

describe('parseEvent', () => {
  it('accepts exactly the coarse fields', () => {
    expect(parseEvent(JSON.stringify(valid))).toEqual(valid);
    for (const outcome of ['failed', 'cancelled'])
      expect(parseEvent(JSON.stringify({ ...stopped, outcome }))).toEqual({ ...stopped, outcome });
    expect(parseEvent(JSON.stringify({ ...stopped, pages: 0 }))?.pages).toBe(0); // never opened
    for (const low of [0, 1, 2, 3, 4])
      for (const blank of [0, 1, 2, 3, 4])
        expect(parseEvent(JSON.stringify({ ...valid, low, blank }))).toMatchObject({ low, blank });
    for (const again of [0, 1])
      for (const tried of [0, 1])
        expect(parseEvent(JSON.stringify({ ...valid, again, tried }))).toMatchObject({ again, tried });
  });

  it('still accepts the four fields alone, from a page cached before the others existed', () => {
    expect(parseEvent(JSON.stringify(old))).toEqual(old);
    for (const outcome of ['done', 'failed', 'cancelled'])
      expect(parseEvent(JSON.stringify({ ...old, outcome }))).toEqual({ ...old, outcome });
    expect(parseEvent(JSON.stringify({ ...old, outcome: 'failed', pages: 0 }))?.pages).toBe(0);
  });

  it('accepts one of our own sites as the source, and nothing else', () => {
    for (const event of [valid, stopped])
      expect(parseEvent(JSON.stringify({ ...event, from: 'polychat' }))).toEqual({
        ...event,
        from: 'polychat',
      });
    for (const from of ['', 'PolyChat', 'polychat-user-42', 'https://example.test/', null, 1, ['polychat']])
      expect(parseEvent(JSON.stringify({ ...valid, from })), JSON.stringify(from)).toBeNull();
    expect(parseEvent(JSON.stringify({ ...old, from: 'polychat' }))).toBeNull(); // older pages don't send it
  });

  it('rejects anything that could carry more than a rough count', () => {
    const bad: unknown[] = [
      { ...valid, name: 'scan.pdf' }, // extra field
      { ...old, name: 'scan.pdf' },
      { ...valid, outcome: 'started' },
      { ...valid, megabytes: 12.5 }, // not rounded
      { ...valid, megabytes: 0 },
      { ...valid, megabytes: 5000 },
      { ...valid, pages: 41 }, // not a multiple of 10
      { ...valid, pages: -10 },
      { ...valid, languages: 5 },
      { ...valid, languages: '1' },
      // The newer fields: a step or a yes/no each, never a share, a count or anything else.
      { ...valid, low: 5 },
      { ...valid, low: -1 },
      { ...valid, low: 0.37 },
      { ...valid, low: '2' },
      { ...valid, low: null },
      { ...valid, blank: 5 },
      { ...valid, blank: 12 },
      { ...valid, blank: [1] },
      { ...valid, again: 2 },
      { ...valid, again: true },
      { ...valid, tried: 2 },
      { ...valid, tried: 'yes' },
      { ...valid, tried: null },
      // And only the mixes the site's pages send: the flags together, the shares together with them,
      // for a finished file and no other.
      { ...old, again: 0 },
      { ...old, tried: 1 },
      { ...old, low: 2, blank: 0 },
      { ...old, again: 0, tried: 1 }, // finished, flags sent, shares missing
      { ...old, again: 0, tried: 1, low: 2 },
      { ...old, again: 0, tried: 1, blank: 0 },
      { ...stopped, low: 0, blank: 0 }, // nothing is known of pages that were never all read
      { ...stopped, outcome: 'failed', low: 3, blank: 3 },
      [valid],
      null,
    ];
    for (const value of bad) expect(parseEvent(JSON.stringify(value)), JSON.stringify(value)).toBeNull();
    expect(parseEvent('not json')).toBeNull();
    expect(parseEvent(JSON.stringify({ ...valid, pad: 'x'.repeat(300) }))).toBeNull(); // too long
  });

  it('has room for the largest event a page can send', () => {
    const largest = { ...valid, megabytes: 4096, pages: 100_000, languages: 4, low: 3, blank: 3, again: 1 };
    expect(parseEvent(JSON.stringify({ ...largest, outcome: 'done' }))).toEqual(largest);
    expect(JSON.stringify({ ...stopped, megabytes: 4096, pages: 100_000 }).length).toBeLessThan(256);
  });
});

describe('POST /api/event', () => {
  const stored = async (event: object) => {
    const writeDataPoint = vi.fn();
    const response = await onRequestPost({
      request: post(JSON.stringify(event)),
      env: { USAGE: { writeDataPoint } },
    });
    expect(response.status).toBe(204);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    return writeDataPoint.mock.calls[0]?.[0] as unknown;
  };

  it('stores only the outcome, the source and the numbers, the first three where they always were', async () => {
    // low, blank, again and tried follow, each plus one: 0 is kept for "not sent".
    expect(await stored(valid)).toEqual({
      indexes: ['done'],
      blobs: ['done', ''],
      doubles: [12, 40, 1, 3, 1, 1, 2],
    });
    expect(await stored({ ...valid, low: 0, blank: 3, again: 1, tried: 0 })).toEqual({
      indexes: ['done'],
      blobs: ['done', ''],
      doubles: [12, 40, 1, 1, 4, 2, 1],
    });
    expect(await stored({ ...valid, from: 'polychat' })).toEqual({
      indexes: ['done'],
      blobs: ['done', 'polychat'],
      doubles: [12, 40, 1, 3, 1, 1, 2],
    });
    // Nothing to measure is a value of its own: neither "none" (1) nor "not sent" (0).
    expect(await stored({ ...valid, low: 4, blank: 4 })).toMatchObject({ doubles: [12, 40, 1, 5, 5, 1, 2] });
  });

  it('stores what was not sent as 0: by an older page, or of a job that did not finish', async () => {
    expect(await stored(old)).toEqual({
      indexes: ['done'],
      blobs: ['done', ''],
      doubles: [12, 40, 1, 0, 0, 0, 0],
    });
    expect(await stored(stopped)).toEqual({
      indexes: ['cancelled'],
      blobs: ['cancelled', ''],
      doubles: [12, 40, 1, 0, 0, 1, 2],
    });
  });

  it('refuses other sites, oversized bodies and invalid events without storing anything', async () => {
    const writeDataPoint = vi.fn();
    const env = { USAGE: { writeDataPoint } };
    const crossSite = await onRequestPost({
      request: post(JSON.stringify(valid), { 'sec-fetch-site': 'cross-site' }),
      env,
    });
    const noHeader = await onRequestPost({ request: post(JSON.stringify(valid), {}), env });
    const invalid = await onRequestPost({ request: post('{"outcome":"done"}'), env });
    const unknown = await onRequestPost({ request: post(JSON.stringify({ ...valid, text: 'x' })), env });
    const oversized = await onRequestPost({
      request: post(JSON.stringify(valid), { 'sec-fetch-site': 'same-origin', 'content-length': '9999' }),
      env,
    });
    expect([crossSite.status, noHeader.status, invalid.status, unknown.status, oversized.status]).toEqual([
      403, 403, 400, 400, 413,
    ]);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('answers other methods with 405', () => {
    const response = onRequest();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('still answers when no dataset is bound (local preview)', async () => {
    const response = await onRequestPost({ request: post(JSON.stringify(valid)), env: {} });
    expect(response.status).toBe(204);
  });
});
