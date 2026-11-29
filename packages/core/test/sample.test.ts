import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, type PDFRef } from 'pdf-lib';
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

describe('extractPages', () => {
  it('keeps only the chosen pages, in the order given', async () => {
    const source = await numberedPdf(5);
    const sample = await PDFDocument.load(await extractPages(source, [3, 1]));
    expect(widths(sample)).toEqual([130, 110]);
  });

  it('leaves the source document unchanged', async () => {
    const source = await sharedResourcesPdf();
    const before = await source.save({ useObjectStreams: false });
    await extractPages(source, [0, 2]);
    expect(await source.save({ useObjectStreams: false })).toEqual(before);
  });

  it('rejects pages outside the document', async () => {
    const source = await numberedPdf(3);
    await expect(extractPages(source, [3])).rejects.toThrow(RangeError);
    await expect(extractPages(source, [-1])).rejects.toThrow(RangeError);
  });

  it('leaves out images that only other pages draw', async () => {
    const source = await sharedResourcesPdf();
    const sample = await PDFDocument.load(await extractPages(source, [1]));
    expect(imageTags(sample)).toEqual(['image-1']);
  });

  it('keeps inherited attributes and narrows inherited resources too', async () => {
    const source = await sharedResourcesPdf();
    const pages = source.catalog.Pages();
    const shared = source.getPage(0).node.get(RESOURCES);
    for (const page of source.getPages()) page.node.delete(RESOURCES);
    pages.set(RESOURCES, shared as PDFRef);
    pages.set(PDFName.of('Rotate'), PDFNumber.of(90));
    const sample = await PDFDocument.load(await extractPages(source, [2]));
    expect(sample.getPage(0).getRotation().angle).toBe(90);
    expect(imageTags(sample)).toEqual(['image-2']);
  });

  it('keeps every image when it cannot be sure which are drawn', async () => {
    // A comment between the name and Do: the scan doesn't follow it, so nothing is removed.
    const source = await sharedResourcesPdf((i) => `q /Im${i} % drawn here\n Do Q`);
    const sample = await PDFDocument.load(await extractPages(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
  });

  it('keeps every image when a drawn form borrows the page resources', async () => {
    const source = await sharedResourcesPdf((i) => (i === 0 ? '/Fm0 Do' : `/Im${i} Do`));
    const form = source.context.register(
      source.context.stream('/Im2 Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }),
    );
    const shared = source.context.lookup(source.getPage(0).node.get(RESOURCES), PDFDict);
    shared.lookup(PDFName.of('XObject'), PDFDict).set(PDFName.of('Fm0'), form);
    const sample = await PDFDocument.load(await extractPages(source, [0]));
    expect(imageTags(sample)).toEqual(['image-0', 'image-1', 'image-2']);
  });
});

describe('drawnNames', () => {
  it('finds the names drawn with Do, decoding #xx escapes', () => {
    expect(drawnNames(encode('q /Im1 Do Q /Im#202\nDo /Fm1 Do'))).toEqual(new Set(['Im1', 'Im 2', 'Fm1']));
  });

  it('is unsure when a Do has no name right before it', () => {
    expect(drawnNames(encode('/Im1 %c\nDo'))).toBeNull();
    expect(drawnNames(encode('(I Do this) Tj /Im1 Do'))).toBeNull();
  });

  it('ignores words that merely contain Do', () => {
    expect(drawnNames(encode('/Done 1 Tf (Dog) Tj /Im1 Do'))).toEqual(new Set(['Im1']));
  });
});
