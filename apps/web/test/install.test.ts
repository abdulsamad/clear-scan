import { afterEach, describe, expect, it, vi } from 'vitest';
import { rememberAsked, wasAsked } from '../src/ask';
import { ASKED_KEY, readWell } from '../src/install';

afterEach(() => vi.unstubAllGlobals());

describe('readWell', () => {
  const well = { read: 3, kept: 0, lowPages: [], failedPages: [], unreadPages: [] };
  it('is a file with no page worth checking', () => {
    expect(readWell(well)).toBe(true);
  });
  it('is not one with no text at all, but one that had its text already is', () => {
    expect(readWell({ ...well, read: 0 })).toBe(false);
    expect(readWell({ ...well, read: 0, kept: 2 })).toBe(true);
  });
  it('is not one with a page low on confidence, not read, or without text though not blank', () => {
    expect(readWell({ ...well, lowPages: [2] })).toBe(false);
    expect(readWell({ ...well, failedPages: [1] })).toBe(false);
    expect(readWell({ ...well, unreadPages: [3] })).toBe(false);
  });
});

describe('asking once', () => {
  it('is remembered on the device, under a key without the brand', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    expect(wasAsked(ASKED_KEY)).toBe(false);
    rememberAsked(ASKED_KEY);
    expect(wasAsked(ASKED_KEY)).toBe(true);
    expect([...stored.keys()]).toEqual([ASKED_KEY]);
    expect(ASKED_KEY).not.toMatch(/clear|scan/i);
  });
  it('fails silently where storage is unavailable', () => {
    const refuse = () => {
      throw new Error('SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(() => rememberAsked(ASKED_KEY)).not.toThrow();
    expect(wasAsked(ASKED_KEY)).toBe(false);
  });
});
