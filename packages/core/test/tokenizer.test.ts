import { describe, expect, it } from 'vitest';
import { stripInvisibleText, stripInvisibleTextOps } from '../src/strip/tokenizer';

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

  it('drops invisible text and, when nothing visible is left, the whole text object', () => {
    const out = strip('q /Im0 Do Q BT /F0 9 Tf 3 Tr 10 20 Td (hidden) Tj [(a) 12 (b)] TJ ET');
    expect(squash(out)).toBe('q /Im0 Do Q');
  });

  it('keeps text objects (and their state) when any visible text remains', () => {
    const out = strip('BT 0 Tr (keep) Tj 3 Tr (drop) Tj 0 Tr (keep2) Tj ET');
    expect(squash(out)).toBe('BT 0 Tr (keep) Tj 3 Tr 0 Tr (keep2) Tj ET');
  });

  it('render mode persists across BT/ET and is restored by Q', () => {
    const out = strip('q 3 Tr BT (a) Tj ET BT (b) Tj ET Q BT (c) Tj ET');
    expect(squash(out)).toBe('q 3 Tr BT ET BT ET Q BT (c) Tj ET');
  });

  it('honours the initial render mode (forms inherit it)', () => {
    expect(squash(strip('q BT (x) Tj ET Q', 3))).toBe('q Q');
  });

  it('replaces \' and " with T* when visible text remains, so later lines keep their place', () => {
    const out = strip('BT 3 Tr (one) \' 1 2 (two) " 0 Tr (three) Tj ET');
    expect(squash(out)).toBe('BT 3 Tr T* T* 0 Tr (three) Tj ET');
  });

  it('is not fooled by operators inside strings, escapes or nested parentheses', () => {
    const out = strip('BT 0 Tr (keep) Tj 3 Tr (a \\) Tj (nested (Tj) here) ET) Tj ET');
    expect(squash(out)).toBe('BT 0 Tr (keep) Tj 3 Tr ET');
  });

  it('handles hex strings and dictionary operands', () => {
    const out = strip('/Span << /MCID 0 >> BDC BT 3 Tr <0001> Tj ET EMC');
    expect(squash(out)).toBe('/Span << /MCID 0 >> BDC EMC');
  });

  it('skips inline image data even if it contains operator-like bytes', () => {
    const stream = 'BT 3 Tr (x) Tj ET BI /W 2 /H 1 /BPC 8 /CS /G ID Tj TJ EI BT (y) Tj ET';
    const out = strip(stream);
    expect(out).toContain('ID Tj TJ EI');
    expect(squash(out)).toBe('BI /W 2 /H 1 /BPC 8 /CS /G ID Tj TJ EI');
  });

  it('ignores comments', () => {
    expect(squash(strip('% (x) Tj\nq BT 3 Tr (y) Tj ET Q'))).toBe('% (x) Tj q Q');
  });
});

describe('stripInvisibleText().textRemains', () => {
  const remains = (s: string) => stripInvisibleText(enc(s)).textRemains;

  it('is false once only invisible text existed', () => {
    expect(remains('q /Im0 Do Q BT /F0 9 Tf 3 Tr (x) Tj ET')).toBe(false);
  });
  it('is true when visible text is drawn', () => {
    expect(remains('BT /F1 12 Tf (visible) Tj ET')).toBe(true);
  });
  it('is true when a font is still selected outside any removed text object', () => {
    expect(remains('/F1 12 Tf BT 3 Tr (x) Tj ET')).toBe(true);
  });
  it('is false for pages without any text', () => {
    expect(remains('q 100 0 0 100 0 0 cm /Im0 Do Q')).toBe(false);
  });
});
