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
    const out = strip('BT 0 Tr (keep) Tj 3 Tr (drop) Tj 0 Tr 0 -14 Td (keep2) Tj ET');
    expect(squash(out)).toBe('BT 0 Tr (keep) Tj 3 Tr 0 Tr 0 -14 Td (keep2) Tj ET');
  });

  it('render mode persists across BT/ET and is restored by Q', () => {
    const out = strip('q 3 Tr BT (a) Tj ET BT (b) Tj ET Q BT (c) Tj ET');
    expect(squash(out)).toBe('q 3 Tr Q BT (c) Tj ET');
  });

  it('honours the initial render mode (forms inherit it)', () => {
    expect(squash(strip('q BT (x) Tj ET Q', 3))).toBe('q Q');
  });

  it('replaces \' and " with T* (and " with its spacing) when visible text remains', () => {
    const out = strip("BT 3 Tr (one) ' 1 2 (two) \" 0 Tr (three) ' ET");
    expect(squash(out)).toBe("BT 3 Tr T* 1 Tw 2 Tc T* 0 Tr (three) ' ET");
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
    const stream = 'BT 3 Tr (x) Tj ET BI /W 5 /H 1 /BPC 8 /CS /G ID Tj TJ EI BT (y) Tj ET';
    const out = strip(stream);
    expect(out).toContain('ID Tj TJ EI');
    expect(squash(out)).toBe('BI /W 5 /H 1 /BPC 8 /CS /G ID Tj TJ EI');
  });

  it('ignores comments', () => {
    expect(squash(strip('% (x) Tj\nq BT 3 Tr (y) Tj ET Q'))).toBe('% (x) Tj q Q');
  });
});

describe('stripInvisibleText keeps what the page looks like', () => {
  const text = (bytes: Uint8Array | null) => squash(bytes && new TextDecoder().decode(bytes));

  it('keeps colour and graphics state set inside a dropped text object', () => {
    const out = strip('BT /F0 12 Tf 3 Tr 1 0 0 rg 72 400 Td (x) Tj ET 100 100 200 60 re f');
    expect(squash(out)).toBe('1 0 0 rg 100 100 200 60 re f');
    const state =
      '/GS0 gs 0.5 0 0 RG 1 0 0 0 k 0 0 0 1 K 0.2 g 0.4 G 2 w [3] 0 d 1 J 1 j 4 M ' +
      '/Perceptual ri 1 i /CS0 cs 0.3 sc /CS1 CS /P0 SCN';
    const out2 = strip(`BT /F0 9 Tf 3 Tr ${state} 10 20 Td (x) Tj ET 0 0 9 9 re B`);
    expect(squash(out2)).toBe(`${state} 0 0 9 9 re B`);
  });

  it('keeps text state that a form drawn later inherits', () => {
    const settings = '/F0 12 Tf 3 Tr 2 Tc 1 Tw 90 Tz 14 TL 3 Ts';
    const out = stripInvisibleText(enc(`BT ${settings} 72 400 Td (x) Tj ET /Fm0 Do`));
    expect(text(out.bytes)).toBe(`${settings} /Fm0 Do`);
    expect(out.textRemains).toBe(true); // the font is still selected
  });

  it('drops text state nothing sees: an image, a Q, or a later setting', () => {
    const image = stripInvisibleText(enc('BT /F0 9 Tf 3 Tr (x) Tj ET /Im0 Do'), 0, (name) => name !== '/Im0');
    expect(text(image.bytes)).toBe('/Im0 Do');
    expect(image.textRemains).toBe(false);
    expect(squash(strip('q BT /F0 9 Tf 3 Tr (x) Tj ET Q /Fm0 Do'))).toBe('q Q /Fm0 Do');
    expect(squash(strip('BT 3 Tr 2 Tc (x) Tj ET BT 0 Tr 0 Tc (y) Tj ET'))).toBe('BT 0 Tr 0 Tc (y) Tj ET');
  });

  it('keeps text state that later visible text uses', () => {
    const out = strip('BT /F0 9 Tf 2 Tc 3 Tr (x) Tj ET BT 0 Tr 72 700 Td (y) Tj ET');
    expect(squash(out)).toBe('/F0 9 Tf 2 Tc BT 0 Tr 72 700 Td (y) Tj ET');
  });

  it('keeps the leading set by TD and the spacing set by "', () => {
    const out = strip('BT 3 Tr 0 -14 TD 5 1 (x) " ET BT 0 Tr (a b) Tj T* (c d) Tj ET');
    expect(squash(out)).toBe('14 TL 5 Tw 1 Tc BT 0 Tr (a b) Tj T* (c d) Tj ET');
  });

  it('keeps invisible text that visible text on the same line continues from', () => {
    expect(strip('BT /F0 14 Tf 3 Tr 12 3 (hidden) " 0 Tr (VISIBLE) Tj ET')).toBeNull();
    expect(strip('BT 3 Tr (a) Tj [(b) 5 (c)] TJ 0 Tr (visible) Tj ET')).toBeNull();
    const out = strip('BT 3 Tr (a) Tj 0 Tr (b) Tj 3 Tr (c) Tj 0 Tr 0 -14 Td (d) Tj ET');
    expect(squash(out)).toBe('BT 3 Tr (a) Tj 0 Tr (b) Tj 3 Tr 0 Tr 0 -14 Td (d) Tj ET');
  });

  it('keeps a text object whose ET may clip (render modes 4-7)', () => {
    expect(squash(strip('BT 7 Tr 3 Tr (x) Tj ET'))).toBe('BT 7 Tr 3 Tr ET');
  });
});

describe('stripInvisibleText and inline images', () => {
  const image = (dict: string, data: string, after = ' EI Q') =>
    `q BT 3 Tr (x) Tj ET BI ${dict} ID ${data}${after}`;
  const untouched = { bytes: null, textRemains: true };

  it('finds the end of unfiltered image data from its size, whatever bytes it holds', () => {
    const data = "\n EI (y) ' Tj \u0001";
    const out = strip(image(`/W ${data.length} /H 1 /CS /G /BPC 8`, data));
    expect(out).toContain(`ID ${data} EI Q`);
    expect(out).not.toContain('(x)');
    expect(strip(image('/W 3 /H 2 /CS /RGB /BPC 8', '123456789abcdefghi'))).toContain(
      'ID 123456789abcdefghi EI',
    );
    expect(strip(image('/W 9 /H 1 /IM true', 'ab'))).toContain('ID ab EI');
    expect(strip(image(`/L ${data.length} /W 1 /H 1 /F /DCT`, data))).toContain(`ID ${data} EI Q`);
  });

  it('leaves the stream alone when the data does not end where its size says', () => {
    expect(stripInvisibleText(enc(image('/W 4 /H 1 /CS /G /BPC 8', 'ab EI c')))).toEqual(untouched);
  });

  it('accepts an EI in compressed data only when ordinary content follows it', () => {
    expect(strip(image('/W 9 /H 9 /F /Fl', '\u0001\u0002\u007f'))).toContain('ID \u0001\u0002\u007f EI Q');
    expect(stripInvisibleText(enc(image('/W 9 /H 9 /F /DCT', 'a EI \u0001\u007f EI', ' Q')))).toEqual(
      untouched,
    );
    expect(strip(image('/W 9 /H 9 /F [/AHx /Fl]', 'EI 4549>'))).toContain('ID EI 4549> EI Q');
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

describe('stripInvisibleText().draws', () => {
  it('lists each XObject drawn with the render mode it inherits', () => {
    const { draws } = stripInvisibleText(enc('/Im0 Do q 3 Tr /Fm0 Do Q BT 3 Tr ET /Fm#31 Do'));
    expect(draws).toEqual([
      { name: 'Im0', renderMode: 0 },
      { name: 'Fm0', renderMode: 3 },
      { name: 'Fm#31', renderMode: 3 },
    ]);
  });
});
