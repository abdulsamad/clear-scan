import { decodePDFRawStream, PDFDocument, PDFName, type PDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { readableRightToLeft, visual, visualOrder } from '../src/engine/layer';

const hex = (text: string) =>
  [...text]
    .flatMap((p) => Array.from({ length: p.length }, (_, k) => p.charCodeAt(k)))
    .map((u) => u.toString(16).toUpperCase().padStart(4, '0'));
const fromHex = (h: string) =>
  String.fromCharCode(...(h.match(/.{4}/g) ?? []).map((u) => Number.parseInt(u, 16)));

describe('visual', () => {
  it.each([
    ['a Hebrew word and its space', 'שלום ', ' םולש'],
    ['punctuation after the word', 'עולם, ', ' ,םלוע'],
    ['a number, kept in its order', '4815162342 ', ' 4815162342'],
    ['a decimal number', '3.14 ', ' 3.14'],
    ['Arabic-Indic digits', '١٢٣ ', ' ١٢٣'],
    ['a word joined to a number', 'ב-2020 ', ' 2020-ב'],
    ['an Arabic word', 'مرحبا ', ' ابحرم'],
    // A sign next to a European number goes with it (the bidi algorithm's rule W5)...
    ['a percentage', '10% ', ' 10%'],
    ['a price', '$5 ', ' $5'],
    ['a price in shekels', '\u20AA50 ', ' \u20AA50'],
    ['a percentage in a word', 'ב-10% ', ' 10%-ב'],
    // ... but a number after an Arabic letter is an Arabic number (W2), and the sign stays outside.
    ['a percentage after an Arabic letter', 'ص10% ', ' %10ص'],
    ['Arabic-Indic digits and the Arabic percent sign', '١٠٪ ', ' ٪١٠'],
  ])('orders %s from left to right', (_, logical, visualOrder) => {
    expect(fromHex(visual(hex(logical)))).toBe(visualOrder);
  });

  it('takes a number after an Arabic word on the line as an Arabic number', () => {
    expect(fromHex(visual(hex('10% '), true))).toBe(' %10');
    // A left-to-right mark (invisible) before the number makes it European again.
    expect(fromHex(visual(hex('\u200E10% '), true)).replace('\u200E', '')).toBe(' 10%');
  });
});

describe('visualOrder', () => {
  const shows = (stream: string) =>
    [...stream.matchAll(/<([0-9A-F]+)>/g)].map((m) => fromHex(m[1] as string));
  // A word, then a percentage after it on the same line, as Tesseract writes them.
  const line = (word: string) =>
    new TextEncoder().encode(
      [
        `BT -1 0 0 1 500 700 Tm /f-0-0 16 Tf 100 Tz [ <${hex(word).join('')}> ] TJ`,
        `${8 * word.length} 0 Td [ <${hex('10% ').join('')}> ] TJ ET`,
      ].join('\n'),
    );
  const rewritten = (stream: Uint8Array) =>
    new TextDecoder('latin1').decode(visualOrder(stream, 500) ?? new Uint8Array());

  it('puts a sign after a number on a Hebrew line, and before it on an Arabic one', () => {
    expect(shows(rewritten(line('שלום ')))).toEqual([' 10%', ' םולש']);
    expect(shows(rewritten(line('بنسبة ')))).toEqual([' %10', ' ةبسنب']);
  });

  it('leaves vertical words where Tesseract put them, on a page with right-to-left words', () => {
    // Tesseract (5.5) turns a vertical word's x axis down its column, without mirroring it.
    const stream = new TextEncoder().encode(
      [
        `BT -1 0 0 1 500 700 Tm /f-0-0 16 Tf 100 Tz [ <${hex('שלום ').join('')}> ] TJ`,
        `0 -1 1 0 300 600 Tm [ <${hex('日本語').join('')}> ] TJ ET`,
      ].join('\n'),
    );
    const out = rewritten(stream);
    expect(out).toContain(`0 -1 1 0 300 600 Tm [<${hex('日本語').join('')}>] TJ`);
    expect(shows(out)).toEqual([' םולש', '日本語']);
  });
});

/**
 * A one-page text-only layer as Tesseract writes it: GlyphLessFont (a CID font, every glyph 500
 * wide, Unicode code units as CIDs) and, per word, a show placed by Tm or Td. `stream` is the content.
 */
async function tesseractLayer(stream: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const { context } = doc;
  const toUnicode = context.stream(
    [
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
      '1 begincodespacerange <0000> <FFFF> endcodespacerange',
      '1 beginbfrange <0000> <FFFF> <0000> endbfrange',
      'endcmap CMapName currentdict /CMap defineresource pop end end',
    ].join('\n'),
  );
  const cidFont = context.obj({
    Type: 'Font',
    Subtype: 'CIDFontType2',
    BaseFont: 'GlyphLessFont',
    CIDSystemInfo: { Registry: context.obj('Adobe'), Ordering: context.obj('Identity'), Supplement: 0 },
    DW: 500,
  });
  const font = context.obj({
    Type: 'Font',
    Subtype: 'Type0',
    BaseFont: 'GlyphLessFont',
    Encoding: 'Identity-H',
    DescendantFonts: [context.register(cidFont)],
    ToUnicode: context.register(toUnicode),
  });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { 'f-0-0': context.register(font) } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(stream)));
  return doc.save();
}

/** The page's content stream, decoded. */
async function contentOf(pdf: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(pdf);
  const stream = doc.context.lookup(doc.getPage(0).node.get(PDFName.of('Contents')));
  return new TextDecoder('latin1').decode(decodePDFRawStream(stream as PDFRawStream).decode());
}

/** pdf.js's text items: what a viewer copies, and where each starts and how wide it is. */
async function items(pdf: Uint8Array) {
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const doc = await task.promise;
  const content = await (await doc.getPage(1)).getTextContent();
  await task.destroy();
  return content.items.flatMap((item) =>
    'str' in item && item.str.trim()
      ? [
          {
            str: item.str,
            x: Math.round((item.transform[4] as number) * 10) / 10,
            width: Math.round(item.width * 10) / 10,
          },
        ]
      : [],
  );
}

describe('readableRightToLeft (ADR 30)', () => {
  // Two Hebrew words and a number on one line, as Tesseract writes them: a mirrored matrix at the
  // first word's right end (x 500), each next word placed relative to the one before. At 16 pt and
  // Tz 100, each glyph is 8 wide: "שלום " (5) runs from 500 to 460, "עולם, " (6) from 455 to 407,
  // "4815 " (5) from 400 to 360. Each word's space is on its left, and pdf.js reports it as an item of
  // its own: the words themselves start 8 further right.
  const line = [
    'BT',
    `3 Tr -1 0 0 1 500 700 Tm /f-0-0 16 Tf 100 Tz [ <${hex('שלום ').join('')}> ] TJ`,
    `45 0 Td 100 Tz [ <${hex('עולם, ').join('')}> ] TJ`,
    `55 0 Td 100 Tz [ <${hex('4815 ').join('')}> ] TJ`,
    'ET',
  ].join('\n');

  it('is copied backwards as Tesseract writes it', async () => {
    const copied = (await items(await tesseractLayer(line))).map((i) => i.str.trim());
    expect(copied).toContain('םולש');
  });

  it('writes the words over the same boxes, spelled in reading order, from left to right', async () => {
    const fixed = await readableRightToLeft(await tesseractLayer(line), 'שלום עולם, 4815');
    // pdf.js reports each word of a line drawn left to right in that order, as for any PDF.
    expect(await items(fixed)).toEqual([
      { str: '4815', x: 368, width: 32 },
      { str: 'עולם,', x: 415, width: 40 },
      { str: 'שלום', x: 468, width: 32 },
    ]);
    const stream = await contentOf(fixed);
    expect(stream.match(/\/ReversedChars BMC/g)).toHaveLength(2); // the Hebrew words, not the number
    expect(stream.match(/ Tm/g)).toHaveLength(1); // one line: the next words move forward along it by Td
  });

  it('keeps a stretched, tilted word on its box', async () => {
    // Tz 50 halves the width; a 2 degree tilt turns the mirrored x axis with the line.
    const [cos, sin] = [Math.cos((2 * Math.PI) / 180), Math.sin((2 * Math.PI) / 180)];
    const tilted = `BT 3 Tr ${-cos} ${-sin} ${-sin} ${cos} 500 700 Tm /f-0-0 16 Tf 50 Tz [ <${hex('שלום ').join('')}> ] TJ ET`;
    const [word] = await items(await readableRightToLeft(await tesseractLayer(tilted), 'שלום'));
    expect(word?.x).toBeCloseTo(500 - 16 * cos, 0); // the 4 letters, 4 wide each, right of the space
    expect(word?.width).toBeCloseTo(16, 0);
  });

  it('leaves a layer without right-to-left text, or without mirrored words, byte for byte', async () => {
    const english = await tesseractLayer(
      `BT 3 Tr 1 0 0 1 72 700 Tm /f-0-0 16 Tf 100 Tz [ <${hex('Hello ').join('')}> ] TJ ET`,
    );
    expect(await readableRightToLeft(english, 'Hello')).toBe(english);
    // Hebrew Tesseract wrote unmirrored (it read the line left to right): nothing to change.
    const unmirrored = await tesseractLayer(
      `BT 3 Tr 1 0 0 1 72 700 Tm /f-0-0 16 Tf 100 Tz [ <${hex('שלום ').join('')}> ] TJ ET`,
    );
    expect(await readableRightToLeft(unmirrored, 'שלום')).toBe(unmirrored);
  });
});
