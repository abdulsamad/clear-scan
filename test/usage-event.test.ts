import { describe, expect, it, vi } from 'vitest';
import { onRequest, onRequestPost, parseEvent } from '../functions/api/event.ts';

const valid = { outcome: 'done', megabytes: 12, pages: 40, languages: 1 };

function post(body: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  return new Request('https://example.test/api/event', { method: 'POST', body, headers });
}

describe('parseEvent', () => {
  it('accepts exactly the four coarse fields', () => {
    expect(parseEvent(JSON.stringify(valid))).toEqual(valid);
    for (const outcome of ['done', 'failed', 'cancelled'])
      expect(parseEvent(JSON.stringify({ ...valid, outcome }))?.outcome).toBe(outcome);
    expect(parseEvent(JSON.stringify({ ...valid, pages: 0 }))?.pages).toBe(0); // never opened
  });

  it('accepts one of our own sites as the source, and nothing else', () => {
    expect(parseEvent(JSON.stringify({ ...valid, from: 'polychat' }))).toEqual({
      ...valid,
      from: 'polychat',
    });
    for (const from of ['', 'PolyChat', 'polychat-user-42', 'https://example.test/', null, 1, ['polychat']])
      expect(parseEvent(JSON.stringify({ ...valid, from })), JSON.stringify(from)).toBeNull();
  });

  it('rejects anything that could carry more than a rough count', () => {
    const bad: unknown[] = [
      { ...valid, name: 'scan.pdf' }, // extra field
      { ...valid, outcome: 'started' },
      { ...valid, megabytes: 12.5 }, // not rounded
      { ...valid, megabytes: 0 },
      { ...valid, megabytes: 5000 },
      { ...valid, pages: 41 }, // not a multiple of 10
      { ...valid, pages: -10 },
      { ...valid, languages: 5 },
      { ...valid, languages: '1' },
      [valid],
      null,
    ];
    for (const value of bad) expect(parseEvent(JSON.stringify(value)), JSON.stringify(value)).toBeNull();
    expect(parseEvent('not json')).toBeNull();
    expect(parseEvent(JSON.stringify({ ...valid, pad: 'x'.repeat(300) }))).toBeNull(); // too long
  });
});

describe('POST /api/event', () => {
  it('stores only outcome, source and the three numbers, and answers 204', async () => {
    const writeDataPoint = vi.fn();
    const response = await onRequestPost({
      request: post(JSON.stringify(valid)),
      env: { USAGE: { writeDataPoint } },
    });
    expect(response.status).toBe(204);
    expect(writeDataPoint).toHaveBeenCalledWith({
      indexes: ['done'],
      blobs: ['done', ''],
      doubles: [12, 40, 1],
    });

    await onRequestPost({
      request: post(JSON.stringify({ ...valid, from: 'polychat' })),
      env: { USAGE: { writeDataPoint } },
    });
    expect(writeDataPoint).toHaveBeenLastCalledWith({
      indexes: ['done'],
      blobs: ['done', 'polychat'],
      doubles: [12, 40, 1],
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
    const oversized = await onRequestPost({
      request: post(JSON.stringify(valid), { 'sec-fetch-site': 'same-origin', 'content-length': '9999' }),
      env,
    });
    expect([crossSite.status, noHeader.status, invalid.status, oversized.status]).toEqual([
      403, 403, 400, 413,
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
