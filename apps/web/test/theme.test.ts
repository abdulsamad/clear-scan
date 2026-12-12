import { describe, expect, it } from 'vitest';
import bootScript from '../public/theme-boot.js?raw';
import { parseTheme, THEME_KEY, THEMES } from '../src/theme';

describe('parseTheme', () => {
  it('takes each known theme', () => {
    for (const theme of THEMES) expect(parseTheme(theme)).toBe(theme);
  });
  it('falls back to auto for nothing or anything unknown', () => {
    expect(parseTheme(null)).toBe('auto');
    expect(parseTheme(undefined)).toBe('auto');
    expect(parseTheme('')).toBe('auto');
    expect(parseTheme('crt')).toBe('auto'); // tried and dropped (ADR 56)
    expect(parseTheme('Dark')).toBe('auto');
    expect(parseTheme('toString')).toBe('auto');
  });
});

/** Runs public/theme-boot.js against a stored value (or a storage that throws) and returns the root's `data-theme`. */
function boot(stored: string | null | Error): string | undefined {
  const dataset: Record<string, string> = {};
  const localStorage = {
    getItem(key: string) {
      if (stored instanceof Error) throw stored;
      return key === THEME_KEY ? stored : null;
    },
  };
  const document = { documentElement: { dataset } };
  new Function('localStorage', 'document', bootScript)(localStorage, document);
  return dataset.theme;
}

describe('theme-boot.js', () => {
  it('applies every stored theme the picker can store, before the app runs', () => {
    for (const theme of THEMES) expect(boot(theme)).toBe(theme === 'auto' ? undefined : theme);
  });
  it('leaves the system theme for nothing stored or anything unknown', () => {
    expect(boot(null)).toBeUndefined();
    expect(boot('crt')).toBeUndefined(); // tried and dropped (ADR 56)
    expect(boot('Dark')).toBeUndefined();
    expect(boot('toString')).toBeUndefined();
  });
  it('does not throw when storage is unavailable', () => {
    expect(boot(new Error('SecurityError'))).toBeUndefined();
  });
});
