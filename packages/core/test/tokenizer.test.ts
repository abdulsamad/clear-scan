import { describe, expect, it } from 'vitest';
import { stripInvisibleTextOps } from '../src/strip/tokenizer';

const enc = (s: string) => new TextEncoder().encode(s);
const strip = (s: string, initial = 0) => {
  const out = stripInvisibleTextOps(enc(s), initial);
  return out === null ? null : new TextDecoder().decode(out);
};
const squash = (s: string | null) => s?.replace(/\s+/g, ' ').trim() ?? null;

describe('stripInvisibleTextOps', () => {
  it('returns null when there is no invisible text', () => {
    expect(strip('q 1 0 0 1 0 0 cm /Im0 Do Q BT /F1 12 Tf (visible) Tj ET')).toBeNull();
  });

  it('removes Tj and TJ (with operands) drawn in render mode 3', () => {
    const out = strip('BT /F0 9 Tf 3 Tr 10 20 Td (hidden) Tj [(a) 12 (b)] TJ ET');
    expect(squash(out)).toBe('BT /F0 9 Tf 3 Tr 10 20 Td ET');
  });

  it('keeps visible text and only strips while mode 3 is active', () => {
    const out = strip('BT 0 Tr (keep) Tj 3 Tr (drop) Tj 0 Tr (keep2) Tj ET');
    expect(squash(out)).toBe('BT 0 Tr (keep) Tj 3 Tr 0 Tr (keep2) Tj ET');
  });

  it('render mode persists across BT/ET and is restored by Q', () => {
    const out = strip('q 3 Tr BT (a) Tj ET BT (b) Tj ET Q BT (c) Tj ET');
    expect(squash(out)).toBe('q 3 Tr BT ET BT ET Q BT (c) Tj ET');
  });

  it('honours the initial render mode (forms inherit it)', () => {
    expect(squash(strip('BT (x) Tj ET', 3))).toBe('BT ET');
  });

  it('replaces \' and " with T* so the line advance is kept', () => {
    const out = strip('BT 3 Tr (one) \' 1 2 (two) " ET');
    expect(squash(out)).toBe('BT 3 Tr T* T* ET');
  });

  it('is not fooled by operators inside strings, escapes or nested parentheses', () => {
    const out = strip('BT 3 Tr (a \\) Tj (nested (Tj) here) ET) Tj ET');
    expect(squash(out)).toBe('BT 3 Tr ET');
  });

  it('handles hex strings and dictionary operands', () => {
    const out = strip('/Span << /MCID 0 >> BDC BT 3 Tr <0001> Tj ET EMC');
    expect(squash(out)).toBe('/Span << /MCID 0 >> BDC BT 3 Tr ET EMC');
  });

  it('skips inline image data even if it contains operator-like bytes', () => {
    const stream = 'BT 3 Tr (x) Tj ET BI /W 2 /H 1 /BPC 8 /CS /G ID Tj TJ EI BT (y) Tj ET';
    const out = strip(stream);
    expect(out).toContain('ID Tj TJ EI');
    expect(squash(out)).toBe('BT 3 Tr ET BI /W 2 /H 1 /BPC 8 /CS /G ID Tj TJ EI BT ET');
  });

  it('ignores comments', () => {
    expect(squash(strip('% (x) Tj\nBT 3 Tr (y) Tj ET'))).toBe('% (x) Tj BT 3 Tr ET');
  });
});
