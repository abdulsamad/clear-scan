import { PDFDict, PDFDocument, PDFName, type PDFRef, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { removeUnreachableObjects, saveCompact, shareIdenticalFonts } from '../src/compact';

/** A form XObject whose resources hold one font with an embedded "font file" stream. */
function formWithFont(doc: PDFDocument, fontBytes: string): PDFRef {
  const file = doc.context.register(doc.context.stream(fontBytes));
  const font = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', FontFile2: file }),
  );
  const fonts = doc.context.obj({});
  fonts.set(PDFName.of('F1'), font);
  const resources = doc.context.obj({});
  resources.set(PDFName.of('Font'), fonts);
  const form = doc.context.stream('BT /F1 1 Tf ET', {
    Type: 'XObject',
    Subtype: 'Form',
    Resources: resources,
  });
  return doc.context.register(form);
}

const fontOf = (doc: PDFDocument, formRef: PDFRef) => {
  const form = doc.context.lookup(formRef) as unknown as { dict: PDFDict };
  const resources = form.dict.get(PDFName.of('Resources')) as PDFDict;
  return (resources.get(PDFName.of('Font')) as PDFDict).get(PDFName.of('F1'))?.toString();
};

describe('shareIdenticalFonts', () => {
  it('points identical fonts at one copy and leaves different ones alone', async () => {
    const doc = await PDFDocument.create();
    const a = formWithFont(doc, 'same glyph-less font');
    const b = formWithFont(doc, 'same glyph-less font');
    const c = formWithFont(doc, 'a different font');
    shareIdenticalFonts(doc, [a, b, c]);
    expect(fontOf(doc, b)).toBe(fontOf(doc, a));
    expect(fontOf(doc, c)).not.toBe(fontOf(doc, a));
  });
});

describe('removeUnreachableObjects', () => {
  it('deletes objects nothing refers to and keeps everything reachable', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const form = formWithFont(doc, 'used font');
    page.node.newXObject('Layer', form);
    const orphan = doc.context.register(doc.context.stream('old content stream nobody uses'));

    const removed = removeUnreachableObjects(doc);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(doc.context.lookup(orphan)).toBeUndefined();
    expect(doc.context.lookup(form)).toBeDefined();
    expect(fontOf(doc, form)).toBeDefined();

    // And the document still saves and reopens with its page.
    const reopened = await PDFDocument.load(await doc.save());
    expect(reopened.getPageCount()).toBe(1);
  });
});

describe('saveCompact', () => {
  /** A born-digital-like PDF: per page, a text content stream, a shared font and a few link annotations. */
  async function bornDigital(pages: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < pages; i++) {
      const page = doc.addPage([612, 792]);
      page.drawText(`Page ${i + 1} of a report written in a word processor`, { x: 72, y: 700, font });
      const links = [0, 1, 2].map((k) =>
        doc.context.register(
          doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600 - k * 20, 300, 615 - k * 20] }),
        ),
      );
      page.node.set(PDFName.of('Annots'), doc.context.obj(links));
    }
    return doc.save(); // pdf-lib, like most writers, uses object streams by default
  }

  it('does not grow a file whose pages are all kept as is', async () => {
    const input = await bornDigital(100);
    const doc = await PDFDocument.load(input, { updateMetadata: false });
    removeUnreachableObjects(doc);
    const output = await saveCompact(doc);
    // Without object streams this comes out about 2.5 times the input.
    expect(output.length).toBeLessThanOrEqual(input.length * 1.05);
    const reopened = await PDFDocument.load(output);
    expect(reopened.getPageCount()).toBe(100);
    expect(reopened.getPage(99).node.Annots()?.size()).toBe(3);
  });

  /** An XMP packet with a PDF/A identification, in attributes or in elements, under `prefix`. */
  const xmp = ({ attributes = '', elements = '', prefix = 'pdfaid' }) =>
    `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:${prefix}="http://www.aiim.org/pdfa/ns/id/" ${attributes}>` +
    `${elements}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

  /** A small file with the given XMP as the catalog's /Metadata, reloaded as the pipeline opens it. */
  async function withMetadata(packet: string | null, compressed = false): Promise<PDFDocument> {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    if (packet !== null) {
      const dict = { Type: 'Metadata', Subtype: 'XML' };
      const stream = compressed ? doc.context.flateStream(packet, dict) : doc.context.stream(packet, dict);
      doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
    }
    return PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
  }

  const structure = (bytes: Uint8Array) => {
    const text = new TextDecoder('latin1').decode(bytes);
    return { objectStreams: text.includes('/ObjStm'), xrefStream: text.includes('/XRef') };
  };

  it('saves a PDF/A-1 file without object streams or a cross-reference stream', async () => {
    for (const doc of [
      await withMetadata(xmp({ attributes: 'pdfaid:part="1" pdfaid:conformance="B"' })),
      await withMetadata(xmp({ attributes: "pdfaid:part='1'" }), true), // compressed metadata stream
      await withMetadata(
        xmp({ elements: '<a:part>1</a:part><a:conformance>A</a:conformance>', prefix: 'a' }),
      ),
    ]) {
      const output = await saveCompact(doc);
      expect(structure(output)).toEqual({ objectStreams: false, xrefStream: false });
      expect((await PDFDocument.load(output)).getPageCount()).toBe(1);
    }
  });

  it('uses object streams for PDF/A-2 and -3 and for files that are not PDF/A', async () => {
    for (const doc of [
      await withMetadata(null),
      await withMetadata(xmp({ attributes: 'pdfaid:part="2" pdfaid:conformance="B"' })),
      await withMetadata(xmp({ elements: '<pdfaid:part>3</pdfaid:part>' })),
      await withMetadata(xmp({ attributes: 'other:part="1"' })), // not the PDF/A namespace
    ]) {
      expect(structure(await saveCompact(doc))).toEqual({ objectStreams: true, xrefStream: true });
    }
  });
});
