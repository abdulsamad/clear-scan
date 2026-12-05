import { describe, expect, it } from 'vitest';
import { jobKey, unfinishedJobs } from '../src/store';

const file = new TextEncoder().encode('%PDF-1.7 pretend file');
const base = { modelHashes: ['aaa'], forceOcr: false };

describe('jobKey', () => {
  it('is stable for the same file, models and options', async () => {
    expect(await jobKey(file, base)).toBe(await jobKey(file.slice(), { ...base }));
  });
  it('changes with anything that could change the output', async () => {
    const key = await jobKey(file, base);
    const otherFile = new TextEncoder().encode('%PDF-1.7 another file');
    expect(await jobKey(otherFile, base)).not.toBe(key);
    expect(await jobKey(file, { ...base, modelHashes: ['bbb'] })).not.toBe(key);
    expect(await jobKey(file, { ...base, modelHashes: ['aaa', 'ccc'] })).not.toBe(key);
    expect(await jobKey(file, { ...base, forceOcr: true })).not.toBe(key);
  });
  it('is a hex SHA-256', async () => {
    expect(await jobKey(file, base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('unfinishedJobs', () => {
  // The store itself is covered end to end (e2e/ux.spec.ts, e2e/resume.spec.ts): there is no
  // IndexedDB in Node. What can be checked here is that its absence is no error (best effort, ADR 47).
  it('is none where the browser has no IndexedDB', async () => {
    expect('indexedDB' in globalThis).toBe(false);
    expect(await unfinishedJobs()).toEqual([]);
  });
});
