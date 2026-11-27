import { PDFDict, PDFDocument, PDFName, type PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { removeUnreachableObjects, shareIdenticalFonts } from '../src/compact';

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
