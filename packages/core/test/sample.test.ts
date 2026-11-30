import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { drawnNames, extractPages } from '../src/sample';

const RESOURCES = PDFName.of('Resources');
const encode = (text: string) => new TextEncoder().encode(text);

/** Pages told apart by width: page i is 100 + 10i points wide. */
async function numberedPdf(pages: number): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([100 + 10 * i, 200]);
  return doc;
}

const widths = (doc: PDFDocument) => doc.getPages().map((page) => page.getWidth());

/** A tiny image XObject, tagged so the test can tell which one it is. */
function image(doc: PDFDocument, tag: string): PDFRef {
  return doc.context.register(
    doc.context.stream(tag, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 1,
      Height: 1,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
    }),
  );
}

/** Three scanned pages sharing one resource dictionary that lists all three images; page i draws Im{i}. */
async function sharedResourcesPdf(draw = (i: number) => `q 100 0 0 100 0 0 cm /Im${i} Do Q`) {
  const doc = await PDFDocument.create();
  const images = [0, 1, 2].map((i) => image(doc, `image-${i}`));
  const shared = doc.context.register(
    doc.context.obj({ XObject: { Im0: images[0], Im1: images[1], Im2: images[2] } }),
  );
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage([100, 100]);
    page.node.set(RESOURCES, shared);
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(draw(i))));
  }
  return doc;
}

/** Tags of the images a document holds. */
function imageTags(doc: PDFDocument): string[] {
  const tags: string[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image')
      tags.push(new TextDecoder().decode(object.contents));
  }
  return tags.sort();
}

/** The pages of a sound file, as pageList would list them. */
const extract = (source: PDFDocument, indices: number[]) => extractPages(source, source.getPages(), indices);

describe('extractPages', () => {
  it('keeps only the chosen pages, in the order given', async () => {
    const source = await numberedPdf(5);
    const sample = await PDFDocument.load(await extract(source, [3, 1]));
    expect(widths(sample)).toEqual([130, 110]);
  });

  it('leaves the source document unchanged', async () => {
    const source = await sharedResourcesPdf();
    const before = await source.save({ useObjectStreams: false });
    await extract(source, [0, 2]);
    expect(await source.save({ useObjectStreams: false })).toEqual(before);
  });

  it('rejects pages outside the document', async () => {
    const source = await numberedPdf(3);
    await expect(extract(source, [3])).rejects.toThrow(RangeError);
    await expect(extract(source, [-1])).rejects.toThrow(RangeError);
  });

  it('leaves out images that only other pages draw', async () => {
    const source = await sharedResourcesPdf();
    const sample = await PDFDocument.load(await extract(source, [1]));
    expect(imageTags(sample)).toEqual(['image-1']);
  });

  it('keeps inherited attributes and narrows inherited resources too', async () => {
    const source = await sharedResourcesPdf();
    const pages = source.catalog.Pages();
    const shared = source.getPage(0).node.get(RESOURCES);
    for (const page of source.getPages()) page.node.delete(RESOURCES);
    pages.set(RESOURCES, shared as PDFRef);
    pages.set(PDFName.of('Rotate'), PDFNumber.of(90));
    const sample = await PDFDocument.load(await extract(source, [2]));
    expect(sample.getPage(0).getRotation().angle).toBe(90);
    expect(imageTags(sample)).toEqual(['image-2']);
  });

  it('keeps every image when it cannot be sure which are drawn', async () => {
    // A comment between the name and Do: the scan doesn't follow it, so nothing is removed.
    const source = await sharedResourcesPdf((i) => `q /Im${i} % drawn here\n Do Q`);
    const sample = await PDFDocument.load(await extract(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
  });

  // Things that draw with the page's resources without a `Do` in the page's content: if any is there,
  // the page is copied whole (found by review; each would drop an image the page shows).
  const fallbacks: [string, (doc: PDFDocument) => Record<string, unknown>][] = [
    [
      'a Type 3 font without resources',
      (doc) => ({
        Font: {
          T3: doc.context.obj({
            Type: 'Font',
            Subtype: 'Type3',
            FontBBox: [0, 0, 1, 1],
            FontMatrix: [1, 0, 0, 1, 0, 0],
            CharProcs: { a: doc.context.register(doc.context.stream('/Im1 Do')) },
            Encoding: { Type: 'Encoding', Differences: [97, 'a'] },
            FirstChar: 97,
            LastChar: 97,
            Widths: [1],
          }),
        },
      }),
    ],
    [
      'a tiling pattern',
      (doc) => ({
        Pattern: {
          P1: doc.context.register(
            doc.context.stream('/Im1 Do', {
              PatternType: 1,
              PaintType: 1,
              TilingType: 1,
              BBox: [0, 0, 1, 1],
            }),
          ),
        },
      }),
    ],
    [
      'a soft mask group without resources',
      (doc) => ({
        ExtGState: {
          GS1: doc.context.obj({
            SMask: {
              S: 'Luminosity',
              G: doc.context.register(
                doc.context.stream('/Im1 Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }),
              ),
            },
          }),
        },
      }),
    ],
  ];
  for (const [what, extra] of fallbacks) {
    it(`keeps every image when the page has ${what}`, async () => {
      const source = await sharedResourcesPdf();
      const shared = source.context.lookup(source.getPage(0).node.get(RESOURCES), PDFDict);
      for (const [key, value] of Object.entries(extra(source)))
        shared.set(PDFName.of(key), source.context.obj(value as Record<string, never>));
      const sample = await PDFDocument.load(await extract(source, [0]));
      expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
    });
  }

  it('reads NUL as whitespace, as PDF does', async () => {
    // "/Im1<NUL>Do" draws Im1; a scan that missed it would drop an image the page shows.
    const source = await sharedResourcesPdf((i) => `q /Im${i}\0Do Q`);
    const sample = await PDFDocument.load(await extract(source, [1]));
    expect(imageTags(sample)).toEqual(['image-1']);
  });

  it('copies the page whole when its content cannot be read', async () => {
    const source = await sharedResourcesPdf();
    const page = source.getPage(0).node;
    const broken = source.context.stream('x', { Filter: 'Fl' }); // pdf.js reads it; pdf-lib can't decode it
    page.set(PDFName.of('Contents'), source.context.register(broken));
    const sample = await PDFDocument.load(await extract(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
  });

  it('keeps layers switched as in the original', async () => {
    const source = await sharedResourcesPdf();
    const layer = source.context.register(source.context.obj({ Type: 'OCG', Name: 'Notes' }));
    source.catalog.set(
      PDFName.of('OCProperties'),
      source.context.obj({ OCGs: [layer], D: { OFF: [layer] } }),
    );
    const sample = await PDFDocument.load(await extract(source, [0]));
    const layers = sample.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
    expect(layers.lookup(PDFName.of('D'), PDFDict).lookup(PDFName.of('OFF'), PDFArray).size()).toBe(1);
  });

  it('does not bring in other pages through links', async () => {
    const source = await sharedResourcesPdf();
    const page = source.getPage(0).node;
    const target = source.getPage(2).ref;
    const link = source.context.register(
      source.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 1, 1], Dest: [target, 'Fit'] }),
    );
    const note = source.context.register(
      source.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 1, 1], P: source.getPage(0).ref }),
    );
    page.set(PDFName.of('Annots'), source.context.obj([link, note]));
    const sample = await PDFDocument.load(await extract(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0']);
    const annots = sample.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(1); // the square stays, as an indirect object
    expect(annots.get(0)).toBeInstanceOf(PDFRef);
  });

  it('keeps every image when a drawn form borrows the page resources', async () => {
    const source = await sharedResourcesPdf((i) => (i === 0 ? '/Fm0 Do' : `/Im${i} Do`));
    const form = source.context.register(
      source.context.stream('/Im2 Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }),
    );
    const shared = source.context.lookup(source.getPage(0).node.get(RESOURCES), PDFDict);
    shared.lookup(PDFName.of('XObject'), PDFDict).set(PDFName.of('Fm0'), form);
    const sample = await PDFDocument.load(await extract(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
  });
});

describe('drawnNames', () => {
  it('finds the names drawn with Do, decoding #xx escapes', () => {
    expect(drawnNames(encode('q /Im1 Do Q /Im#202\nDo /Fm1 Do'))).toEqual(new Set(['Im1', 'Im 2', 'Fm1']));
  });

  it('treats NUL as whitespace but not other control bytes', () => {
    expect(drawnNames(new Uint8Array([...encode('/Im1'), 0, ...encode('Do')]))).toEqual(new Set(['Im1']));
  });

  it('is unsure when a Do has no name right before it', () => {
    expect(drawnNames(encode('/Im1 %c\nDo'))).toBeNull();
    expect(drawnNames(encode('(I Do this) Tj /Im1 Do'))).toBeNull();
  });

  it('ignores words that merely contain Do', () => {
    expect(drawnNames(encode('/Done 1 Tf (Dog) Tj /Im1 Do'))).toEqual(new Set(['Im1']));
  });
});
