import { PDFDict, PDFDocument, PDFName, type PDFObject, PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cleanPage, decodeStream, type FormMemo, prepareForms } from '../src/strip/page';

const AP = PDFName.of('AP');
const N = PDFName.of('N');
const HIDDEN = 'q BT /F0 9 Tf 3 Tr 10 10 Td (OldAnnotationText) Tj ET Q';
const VISIBLE = '0 0 1 rg 0 0 20 10 re f';

/**
 * Two pages: page 0 is read (OCR'd), page 1 is kept as is. Page 0 has annotations A (its own appearance
 * stream, which page 1's annotation D also uses), B (shown by both pages, as broken files have) and C
 * (a checkbox: one appearance per state). Every appearance holds old hidden text and a visible box.
 */
async function build() {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const appearance = () =>
    context.register(
      context.stream(`${HIDDEN} ${VISIBLE}`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 10] }),
    );
  const annotation = (ap: PDFObject) =>
    context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 20, 10], AP: ap }));
  const shared = appearance();
  const a = annotation(context.obj({ N: shared }));
  const b = annotation(context.obj({ N: appearance() }));
  const c = annotation(context.obj({ N: context.obj({ On: appearance(), Off: appearance() }) }));
  const d = annotation(context.obj({ N: shared }));
  const [read, kept] = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  read.node.set(PDFName.of('Annots'), context.obj([a, b, c]));
  kept.node.set(PDFName.of('Annots'), context.obj([d, b]));
  /** The decoded content of an annotation's appearance, along the given /AP keys. */
  const content = (annot: PDFRef, ...path: string[]) => {
    let object: PDFObject | undefined = (context.lookup(annot) as PDFDict).get(AP);
    for (const key of path) object = (context.lookup(object) as PDFDict).get(PDFName.of(key));
    return new TextDecoder().decode(decodeStream(context.lookup(object)) ?? undefined);
  };
  const apOf = (annot: PDFRef) => (context.lookup(annot) as PDFDict).get(AP);
  return { doc, a, b, c, d, shared, content, apOf, pages: [read.node, kept.node] };
}

describe('cleanPage and annotation appearances (ADR 32)', () => {
  it("removes old hidden text from the appearances of a read page's own annotations", async () => {
    const { doc, a, c, content, pages } = await build();
    const memo: FormMemo = new Map();
    await prepareForms(doc, memo, pages, [pages[0] as never]);
    cleanPage(doc, pages[0] as never, memo);
    for (const path of [['N'], ['N', 'On'], ['N', 'Off']]) {
      const annot = path.length === 1 ? a : c;
      expect(content(annot, ...path), path.join('/')).not.toContain('OldAnnotationText');
      expect(content(annot, ...path), path.join('/')).toContain(VISIBLE);
    }
  });

  it('leaves a kept page, its annotations and the appearance streams they draw untouched', async () => {
    const { doc, b, d, shared, content, apOf, pages } = await build();
    const before = { b: apOf(b), d: apOf(d), sharedText: content(d, 'N') };
    const memo: FormMemo = new Map();
    await prepareForms(doc, memo, pages, [pages[0] as never]);
    cleanPage(doc, pages[0] as never, memo);
    // B is shown by the kept page too: left as it is.
    expect(apOf(b)).toBe(before.b);
    expect(content(b, 'N')).toContain('OldAnnotationText');
    // D shares A's appearance stream: A now draws a cleaned copy, D still the original.
    expect(apOf(d)).toBe(before.d);
    expect((doc.context.lookup(apOf(d)) as PDFDict).get(N)).toBe(shared);
    expect(content(d, 'N')).toBe(before.sharedText);
  });

  it('reads an /Annots that is not an array as no annotations, as pdf.js does', async () => {
    const { doc, a, content, pages } = await build();
    const [read, kept] = pages;
    kept?.set(PDFName.of('Annots'), doc.context.obj(5));
    const memo: FormMemo = new Map();
    await prepareForms(doc, memo, pages, [read as never]);
    cleanPage(doc, read as never, memo);
    expect(content(a, 'N')).not.toContain('OldAnnotationText');
    // A read page's own broken /Annots: nothing to clean, and the page is cleaned all the same.
    read?.set(PDFName.of('Annots'), doc.context.obj({ Type: 'Annot' }));
    expect(() => cleanPage(doc, read as never, memo)).not.toThrow();
  });

  it('cleans no annotation when it is not known which ones kept pages show', async () => {
    const { doc, a, apOf, pages } = await build();
    const before = apOf(a);
    cleanPage(doc, pages[0] as never, new Map()); // without prepareForms
    expect(apOf(a)).toBe(before);
  });
});
