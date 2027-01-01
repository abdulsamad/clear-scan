import { afterEach, describe, expect, it, vi } from 'vitest';
import { countUsed, filesUsed, STAR_KEY, USED_KEY } from '../src/star';

afterEach(() => vi.unstubAllGlobals());

function storage(start: Record<string, string> = {}): Map<string, string> {
  const stored = new Map(Object.entries(start));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  return stored;
}

describe('files converted in this browser', () => {
  it('are counted, going on from the 1 kept before there was a count', () => {
    storage();
    expect(filesUsed()).toBe(0);
    countUsed();
    expect(filesUsed()).toBe(1);
    storage({ [USED_KEY]: '1' });
    countUsed();
    expect(filesUsed()).toBe(2);
  });
  it('start again from a value that is not a number', () => {
    storage({ [USED_KEY]: 'yes' });
    expect(filesUsed()).toBe(0);
    countUsed();
    expect(filesUsed()).toBe(1);
  });
  it('are none where storage is unavailable', () => {
    const refuse = () => {
      throw new Error('SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });
    expect(() => countUsed()).not.toThrow();
    expect(filesUsed()).toBe(0);
  });
  it('are kept under keys without the brand', () => {
    expect(USED_KEY + STAR_KEY).not.toMatch(/clear|scan/i);
  });
});
