import { PDFDocument, PDFName, type PDFObject, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { displayedPage, graftLayer } from '../src/graft';

/**
 * Pages with odd /MediaBox, /CropBox and /Rotate entries. pdf.js itself is the reference: the layer
 * must cover exactly what it renders, since that image is what Tesseract read.
 */
type Entries = Record<string, unknown>;
interface Shape {
  page: Entries;
  parent?: Entries;
}

const shapes: Record<string, Shape> = {
  'a plain page': { page: { MediaBox: [0, 0, 612, 792] } },
  'a CropBox inside the MediaBox': { page: { MediaBox: [0, 0, 1000, 1000], CropBox: [100, 100, 712, 892] } },
  'a negative origin': { page: { MediaBox: [-306, -396, 306, 396] } },
  'a CropBox larger than the MediaBox': {
    page: { MediaBox: [0, 0, 612, 792], CropBox: [-150, -150, 762, 942] },
  },
  'a CropBox partly outside the MediaBox': {
    page: { MediaBox: [0, 0, 612, 792], CropBox: [200, 0, 812, 792] },
  },
  'a CropBox outside the MediaBox': { page: { MediaBox: [0, 0, 612, 792], CropBox: [700, 0, 900, 792] } },
  'a CropBox touching the MediaBox': { page: { MediaBox: [0, 0, 612, 792], CropBox: [612, 0, 900, 792] } },
  'an inverted MediaBox': { page: { MediaBox: [612, 792, 0, 0] } },
  'an inverted CropBox': { page: { MediaBox: [0, 0, 612, 792], CropBox: [500, 700, 100, 50] } },
  'a zero MediaBox': { page: { MediaBox: [0, 0, 0, 0] } },
  'a zero-width CropBox': { page: { MediaBox: [0, 0, 612, 792], CropBox: [100, 100, 100, 500] } },
  'no MediaBox anywhere': { page: {} },
  'a MediaBox of three numbers': { page: { MediaBox: [0, 0, 500] } },
  'a MediaBox with a name in it': { page: { MediaBox: [0, 0, '/A4', 842] } },
  'boxes inherited from /Pages': {
    page: {},
    parent: { MediaBox: [0, 0, 842, 595], CropBox: [20, 20, 822, 575], Rotate: 90 },
  },
  "the page's own bad MediaBox over a good inherited one": {
    page: { MediaBox: [0, 0, 0, 0] },
    parent: { MediaBox: [0, 0, 500, 500] },
  },
  'a CropBox in an indirect object': {
    page: { MediaBox: [0, 0, 612, 792], CropBox: 'ref:[50, 60, 550, 760]' },
  },
  '/Rotate 90 with a clipped CropBox': {
    page: { MediaBox: [0, 0, 612, 792], CropBox: [100, -50, 700, 700], Rotate: 90 },
  },
  '/Rotate -90': { page: { MediaBox: [0, 0, 612, 792], Rotate: -90 } },
  '/Rotate 540': { page: { MediaBox: [0, 0, 612, 792], Rotate: 540 } },
  '/Rotate 45': { page: { MediaBox: [0, 0, 612, 792], Rotate: 45 } },
  '/Rotate that is a name': { page: { MediaBox: [0, 0, 612, 792], Rotate: '/Ninety' } },
};

function value(doc: PDFDocument, entry: unknown): PDFObject {
  if (typeof entry === 'string' && entry.startsWith('ref:')) {
    return doc.context.register(doc.context.obj(JSON.parse(entry.slice(4)) as number[]));
  }
  if (typeof entry === 'string') return PDFName.of(entry.slice(1));
  if (Array.isArray(entry)) return doc.context.obj(entry.map((item) => value(doc, item)));
  return doc.context.obj(entry as number);
}

async function pageWith(shape: Shape): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  page.node.delete(PDFName.of('MediaBox'));
  for (const [key, entry] of Object.entries(shape.page)) page.node.set(PDFName.of(key), value(doc, entry));
  for (const [key, entry] of Object.entries(shape.parent ?? {})) {
    doc.catalog.Pages().set(PDFName.of(key), value(doc, entry));
  }
  return doc;
}

async function pdfjsPage(bytes: Uint8Array) {
  const doc = await getDocument({ data: bytes, verbosity: 0 }).promise;
  return doc.getPage(1);
}

/** A text-only layer like Tesseract's, one invisible word at (72, 700) on a 612 x 792 page. */
async function layerPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.setFontDictionary(PDFName.of('F1'), font.ref);
  const content = doc.context.register(doc.context.stream('BT /F1 12 Tf 3 Tr 72 700 Td (Marker) Tj ET'));
  page.node.set(PDFName.of('Contents'), content);
  return doc.save();
}

describe('displayedPage', () => {
  it.each(Object.keys(shapes))('matches what pdf.js renders for %s', async (name) => {
    const doc = await pageWith(shapes[name]!);
    const reference = await pdfjsPage(await doc.save());
    const { view, rotation } = displayedPage(doc.getPage(0).node);

    expect([view.x, view.y, view.x + view.width, view.y + view.height]).toEqual(reference.view);
    expect(((rotation % 360) + 360) % 360).toBe(reference.rotate);
  });
});

describe('graftLayer on pages with odd boxes', () => {
  it.each(Object.keys(shapes))('puts the words where pdf.js showed them for %s', async (name) => {
    const doc = await pageWith(shapes[name]!);
    await graftLayer(doc, doc.getPage(0), await layerPdf(), 0, 0, new Map());
    const page = await pdfjsPage(await doc.save());

    // Where (72, 700) of the layer appears on the rendered page, back in user space.
    const viewport = page.getViewport({ scale: 1 });
    const [x, y] = viewport.convertToPdfPoint(
      (72 / 612) * viewport.width,
      ((792 - 700) / 792) * viewport.height,
    ) as [number, number];
    const { items } = await page.getTextContent();
    const word = items.find((item) => 'str' in item && item.str === 'Marker');
    if (!word || !('transform' in word)) throw new Error('the layer has no text');
    expect(word.transform[4]).toBeCloseTo(x, 3);
    expect(word.transform[5]).toBeCloseTo(y, 3);
  });
});
