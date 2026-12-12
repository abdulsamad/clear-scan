import { describe, expect, it } from 'vitest';
import { nextTheme, parseTheme, type Theme, THEMES, themeButtonLabel } from '../src/theme';

describe('parseTheme', () => {
  it('takes each known theme', () => {
    for (const theme of THEMES) expect(parseTheme(theme)).toBe(theme);
  });
  it('falls back to auto for nothing or anything unknown', () => {
    expect(parseTheme(null)).toBe('auto');
    expect(parseTheme(undefined)).toBe('auto');
    expect(parseTheme('')).toBe('auto');
    expect(parseTheme('CRT')).toBe('auto');
    expect(parseTheme('toString')).toBe('auto');
  });
});

describe('nextTheme', () => {
  it('cycles auto, light, dark, crt and back to auto', () => {
    expect(nextTheme('auto')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('crt');
    expect(nextTheme('crt')).toBe('auto');
  });
  it('visits every theme once per round', () => {
    const seen = new Set<Theme>();
    let theme: Theme = THEMES[0];
    for (let i = 0; i < THEMES.length; i++) {
      seen.add(theme);
      theme = nextTheme(theme);
    }
    expect(seen.size).toBe(THEMES.length);
    expect(theme).toBe(THEMES[0]);
  });
});

describe('themeButtonLabel', () => {
  it('names the theme now and the one a press moves to', () => {
    expect(themeButtonLabel('dark')).toBe('Theme: Dark. Switch to CRT');
    expect(themeButtonLabel('crt')).toBe('Theme: CRT. Switch to Auto');
  });
});
