import { PDFDict, PDFDocument, PDFName, type PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { graftLayer } from '../src/graft';
import { decodeStream, type FormMemo } from '../src/strip/page';

const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');

/** A one-page text-only layer like Tesseract's: the word in invisible text (render mode 3). */
async function layerPdf(word: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const content = doc.context.register(doc.context.stream(`BT /F1 12 Tf 3 Tr 72 700 Td (${word}) Tj ET`));
  page.node.set(PDFName.of('Contents'), content);
  return doc.save();
}

type Sharing = 'one Resources object' | 'Resources inherited from /Pages' | 'one XObject dictionary';

/** Two "scanned" pages that draw their images through resources shared in the given way. */
async function scannedDoc(sharing: Sharing): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const image = (shade: number) =>
    doc.context.register(
      doc.context.stream(new Uint8Array([shade]), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 1,
        Height: 1,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      }),
    );
  const xobjects = doc.context.obj({});
  xobjects.set(PDFName.of('Im1'), image(0));
  xobjects.set(PDFName.of('Im2'), image(128));
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  for (const [i, page] of pages.entries()) {
    const content = doc.context.stream(`q 612 0 0 792 0 0 cm /Im${i + 1} Do Q`);
    page.node.set(PDFName.of('Contents'), doc.context.register(content));
  }
  if (sharing === 'one XObject dictionary') {
    for (const page of pages) page.node.set(RESOURCES, doc.context.obj({ XObject: xobjects }));
  } else {
    const shared = doc.context.register(doc.context.obj({ XObject: xobjects }));
    if (sharing === 'one Resources object') {
      for (const page of pages) page.node.set(RESOURCES, shared);
    } else {
      for (const page of pages) page.node.delete(RESOURCES);
      doc.catalog.Pages().set(RESOURCES, shared);
    }
  }
  return doc;
}

const text = (doc: PDFDocument, form: PDFRef) =>
  new TextDecoder().decode(decodeStream(doc.context.lookup(form)));
const xobjectRefs = (doc: PDFDocument, pageIndex: number) => {
  const resources = doc.getPage(pageIndex).node.Resources() as PDFDict;
  const xobjects = doc.context.lookup(resources.get(XOBJECT)) as PDFDict;
  return xobjects.values().map(String);
};

describe('graftLayer on pages that share resources', () => {
  it.each<Sharing>(['one Resources object', 'Resources inherited from /Pages', 'one XObject dictionary'])(
    'keeps every page its own layer when pages use %s',
    async (sharing) => {
      const doc = await scannedDoc(sharing);
      const forms: FormMemo = new Map();
      // Assembly grafts page after page: cleaning page 2 must not strip page 1's new layer.
      const first = await graftLayer(doc, 0, await layerPdf('Alpha'), 0, forms);
      const second = await graftLayer(doc, 1, await layerPdf('Bravo'), 0, forms);

      expect(text(doc, first)).toContain('(Alpha) Tj');
      expect(text(doc, second)).toContain('(Bravo) Tj');
      // Each page lists only its own layer, next to the images it already drew.
      expect(xobjectRefs(doc, 0)).toContain(first.toString());
      expect(xobjectRefs(doc, 0)).not.toContain(second.toString());
      expect(xobjectRefs(doc, 1)).toContain(second.toString());
      expect(xobjectRefs(doc, 1)).not.toContain(first.toString());
      for (const page of [0, 1]) expect(xobjectRefs(doc, page)).toHaveLength(3);

      // It still saves and reopens with both pages.
      expect((await PDFDocument.load(await doc.save())).getPageCount()).toBe(2);
    },
  );
});
