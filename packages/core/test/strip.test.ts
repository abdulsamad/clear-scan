import { deflateSync } from 'node:zlib';
import { PDFDict, PDFDocument, PDFName, type PDFPage } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cleanPage, decodeStream, type FormMemo } from '../src/strip/page';

const CONTENTS = PDFName.of('Contents');
const enc = (s: string) => new TextEncoder().encode(s);
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A page drawing an image (/Im0) and able to draw a form (/Fm0), with a font for old OCR text. */
async function scannedPage(): Promise<{ doc: PDFDocument; page: PDFPage }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const image = doc.context.stream(new Uint8Array([0]), {
    Type: 'XObject',
    Subtype: 'Image',
    Width: 1,
    Height: 1,
    ColorSpace: 'DeviceGray',
    BitsPerComponent: 8,
  });
  const font = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }),
  );
  const form = doc.context.stream('BT /F0 12 Tf 72 300 Td (inherits the render mode) Tj ET', {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 612, 792],
    Resources: { Font: { F0: font } },
  });
  page.node.set(
    PDFName.of('Resources'),
    doc.context.obj({
      Font: { F0: font },
      XObject: { Im0: doc.context.register(image), Fm0: doc.context.register(form) },
    }),
  );
  return { doc, page };
}

const content = (doc: PDFDocument, page: PDFPage) =>
  squash(new TextDecoder().decode(decodeStream(doc.context.lookup(page.node.get(CONTENTS))) ?? undefined));
const hasFonts = (page: PDFPage) => (page.node.Resources() as PDFDict).has(PDFName.of('Font'));

/** PNG-predict `data` in rows of `columns` bytes, cycling through the five row filters. */
function pngPredict(data: Uint8Array, columns: number): Uint8Array {
  const rows: number[] = [];
  let prev = new Uint8Array(columns);
  for (let r = 0; r * columns < data.length; r++) {
    const row = new Uint8Array(columns).fill(32);
    row.set(data.subarray(r * columns, (r + 1) * columns));
    const type = r % 5;
    rows.push(type);
    for (let k = 0; k < columns; k++) {
      const left = k ? (row[k - 1] ?? 0) : 0;
      const up = prev[k] ?? 0;
      const upLeft = k ? (prev[k - 1] ?? 0) : 0;
      const p = left + up - upLeft;
      const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      const predicted = [0, left, up, (left + up) >> 1, paeth][type] ?? 0;
      rows.push(((row[k] ?? 0) - predicted) & 0xff);
    }
    prev = row;
  }
  return new Uint8Array(rows);
}

describe('cleanPage keeps what the page looks like', () => {
  const drawing = 'q 612 0 0 792 0 0 cm /Im0 Do Q 0 0 1 rg 100 100 200 60 re f';
  const ocr = 'BT /F0 12 Tf 3 Tr 72 400 Td (old ocr text) Tj ET';

  it('reads content streams compressed with a PNG predictor', async () => {
    const { doc, page } = await scannedPage();
    const columns = 8;
    const stream = doc.context.stream(deflateSync(pngPredict(enc(`${ocr} ${drawing}`), columns)), {
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 12, Columns: columns },
    });
    page.node.set(CONTENTS, doc.context.register(stream));
    cleanPage(doc, page.node, new Map() as FormMemo);
    expect(content(doc, page)).toBe(drawing);
    expect(hasFonts(page)).toBe(false);
  });

  it('reads content streams compressed with a TIFF predictor', async () => {
    const { doc, page } = await scannedPage();
    const raw = enc(`${drawing} ${ocr}`);
    const predicted = raw.map((v, k) => (k % 4 ? v - (raw[k - 1] ?? 0) : v) & 0xff);
    const stream = doc.context.stream(deflateSync(predicted), {
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 2, Columns: 4 },
    });
    page.node.set(CONTENTS, doc.context.register(stream));
    cleanPage(doc, page.node, new Map() as FormMemo);
    expect(content(doc, page)).toBe(drawing);
  });

  it('leaves a content stream alone when its predictor cannot be undone', async () => {
    const { doc, page } = await scannedPage();
    const stream = doc.context.stream(deflateSync(enc(`${drawing} ${ocr}`)), {
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 2, Columns: 4, BitsPerComponent: 4 },
    });
    const ref = doc.context.register(stream);
    page.node.set(CONTENTS, ref);
    cleanPage(doc, page.node, new Map() as FormMemo);
    expect(page.node.get(CONTENTS)).toBe(ref);
    expect(hasFonts(page)).toBe(true);
  });

  it('keeps the render mode a form drawn after the old text inherits', async () => {
    const { doc, page } = await scannedPage();
    page.node.set(CONTENTS, doc.context.register(doc.context.stream(`${drawing} ${ocr} /Fm0 Do`)));
    cleanPage(doc, page.node, new Map() as FormMemo);
    expect(content(doc, page)).toBe(`${drawing} /F0 12 Tf 3 Tr /Fm0 Do`);
    expect(hasFonts(page)).toBe(true);
  });

  it('still drops the old fonts when only an image is drawn after the old text', async () => {
    const { doc, page } = await scannedPage();
    page.node.set(CONTENTS, doc.context.register(doc.context.stream(`${ocr} ${drawing}`)));
    cleanPage(doc, page.node, new Map() as FormMemo);
    expect(content(doc, page)).toBe(drawing);
    expect(hasFonts(page)).toBe(false);
  });
});
