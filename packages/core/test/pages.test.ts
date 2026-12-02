import { PDFDict, PDFDocument, PDFName, PDFNull, PDFRef } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { graftLayer } from '../src/graft';
import { removeUnreachableObjects, saveCompact } from '../src/compact';
import { OcrError, openForEditing } from '../src/open';
import { pageList } from '../src/pages';
import { extractPages } from '../src/sample';
import { type FormMemo, prepareForms } from '../src/strip/page';

const TYPE = PDFName.of('Type');
const KIDS = PDFName.of('Kids');
const COUNT = PDFName.of('Count');
const PARENT = PDFName.of('Parent');

/** A one-page text-only layer like Tesseract's: the word in invisible text (render mode 3). */
async function layerPdf(word: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: doc.context.register(font) } }));
  const content = doc.context.register(doc.context.stream(`BT /F1 12 Tf 3 Tr 72 700 Td (${word}) Tj ET`));
  page.node.set(PDFName.of('Contents'), content);
  return doc.save();
}

/**
 * Pages told apart by width (page n is 100 + n points wide), with the page tree rebuilt by `damage`,
 * saved and opened again: pdf-lib's parser then sees the damage as it would in a real file.
 */
async function damagedPdf(
  pageCount: number,
  damage: (doc: PDFDocument, root: PDFDict, rootRef: PDFRef, pages: PDFRef[]) => void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = Array.from({ length: pageCount }, (_, n) => doc.addPage([100 + n, 792]).ref);
  const rootRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef;
  damage(doc, doc.catalog.Pages(), rootRef, pages);
  // No addDefaultPage: pdf-lib would walk the (maybe looping) tree to count its pages.
  return doc.save({ useObjectStreams: false, addDefaultPage: false });
}

/** pdf.js's and pdf-lib's copies of the same file, as the pipeline and preview open them. */
async function open(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const source = await task.promise;
  const editable = await openForEditing(bytes);
  return { source, editable, close: () => task.destroy() };
}

async function pdfjsRefs(bytes: Uint8Array): Promise<string[]> {
  const { source, close } = await open(bytes);
  const refs = [];
  for (let n = 1; n <= source.numPages; n++) {
    const { ref } = await source.getPage(n);
    refs.push(`${ref?.num} ${ref?.gen} R`);
  }
  await close();
  return refs;
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const { source, close } = await open(bytes);
  const texts = [];
  for (let n = 1; n <= source.numPages; n++) {
    const content = await (await source.getPage(n)).getTextContent();
    texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  await close();
  return texts;
}

/**
 * Assembly as the pipeline does it, every page OCR'd: the form analysis gets pageList's leaves, each
 * page object is grafted once, and the file is saved as the pipeline saves it (no page count).
 */
async function convert(bytes: Uint8Array): Promise<{ widths: number[]; refs: string[]; output: Uint8Array }> {
  const { source, editable, close } = await open(bytes);
  const pages = await pageList(source, editable);
  await close();
  const forms: FormMemo = new Map();
  const leaves = [...new Set(pages.map((page) => page.node))];
  await prepareForms(editable, forms, leaves, leaves);
  for (const page of new Set(pages))
    await graftLayer(editable, page, await layerPdf(`Width${page.getWidth()}`), 0, 0, forms);
  removeUnreachableObjects(editable);
  return {
    widths: pages.map((page) => page.getWidth()),
    refs: pages.map((page) => page.ref.toString()),
    output: await saveCompact(editable),
  };
}

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** A PDF written by hand, objects numbered from 1, so the page tree can be as broken as needed. */
function rawPdf(objects: string[]): Uint8Array {
  let text = '%PDF-1.7\n';
  const offsets = objects.map((body, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) text += `${String(offset).padStart(10, '0')} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return latin1(text);
}

const stream = (content: string, dict = '') =>
  `<< ${dict} /Length ${content.length} >>\nstream\n${content}\nendstream`;

describe('pageList', () => {
  it("is pdf-lib's own page list for a sound file", async () => {
    const bytes = await damagedPdf(3, () => {});
    const { source, editable, close } = await open(bytes);
    const pages = await pageList(source, editable);
    await close();
    expect(pages.map((page) => page.ref)).toEqual(editable.getPages().map((page) => page.ref));
  });

  it('includes a page without /Type /Page, as pdf.js does', async () => {
    const bytes = await damagedPdf(3, (doc, _root, _rootRef, pages) => {
      (doc.context.lookup(pages[1] as PDFRef) as PDFDict).delete(TYPE);
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2); // pdf-lib alone skips it
    const { widths, refs, output } = await convert(bytes);
    expect(widths).toEqual([100, 101, 102]);
    expect(refs).toEqual(await pdfjsRefs(bytes));
    // Each page got its own text, and the page object was saved as it was found (still no /Type).
    expect(await pageTexts(output)).toEqual(['Width100', 'Width101', 'Width102']);
    expect((await PDFDocument.load(output)).getPageCount()).toBe(2);
  });

  it('reads a page tree whose /Kids loop back to an ancestor', async () => {
    const bytes = await damagedPdf(2, (doc, root, rootRef, [first, second]) => {
      const middle = doc.context.register(
        doc.context.obj({ Type: 'Pages', Parent: rootRef, Kids: [second as PDFRef, rootRef], Count: 1 }),
      );
      (doc.context.lookup(second as PDFRef) as PDFDict).set(PARENT, middle);
      root.set(KIDS, doc.context.obj([first as PDFRef, middle]));
      root.set(COUNT, doc.context.obj(2));
    });
    // pdf-lib alone overflows the stack counting the pages.
    await expect(PDFDocument.load(bytes).then((doc) => doc.getPageCount())).rejects.toThrow(RangeError);
    const { widths, refs, output } = await convert(bytes);
    expect(widths).toEqual([100, 101]);
    expect(refs).toEqual(await pdfjsRefs(bytes));
    expect(await pageTexts(output)).toEqual(['Width100', 'Width101']);
  });

  it('gives a page object listed twice one page, so it gets one text layer', async () => {
    const bytes = await damagedPdf(2, (doc, root, _rootRef, [first, second]) => {
      root.set(KIDS, doc.context.obj([first as PDFRef, second as PDFRef, first as PDFRef]));
      root.set(COUNT, doc.context.obj(3));
    });
    const { source, editable, close } = await open(bytes);
    const pages = await pageList(source, editable);
    await close();
    expect(pages).toHaveLength(3);
    expect(pages[2]).toBe(pages[0]);
    const { output } = await convert(bytes);
    expect(await pageTexts(output)).toEqual(['Width100', 'Width101', 'Width100']);
  });

  it('reads inherited attributes through a /Pages node without /Type', async () => {
    const bytes = await damagedPdf(2, (doc, root, rootRef, [first, second]) => {
      const middle = doc.context.register(
        doc.context.obj({ Parent: rootRef, Kids: [second as PDFRef], Count: 1, Rotate: 90 }),
      );
      (doc.context.lookup(second as PDFRef) as PDFDict).set(PARENT, middle);
      root.set(KIDS, doc.context.obj([first as PDFRef, middle]));
    });
    const { source, editable, close } = await open(bytes);
    const pages = await pageList(source, editable);
    await close();
    expect(pages.map((page) => page.getRotation().angle)).toEqual([0, 90]);
  });

  it('reads a page whose /Parent links loop, and saves a tree that no longer loops (ADR 27)', async () => {
    const bytes = await damagedPdf(2, (doc, root, rootRef, [first, second]) => {
      const middle = doc.context.register(
        doc.context.obj({ Type: 'Pages', Parent: rootRef, Kids: [second as PDFRef], Count: 1 }),
      );
      (doc.context.lookup(middle) as PDFDict).set(PARENT, middle);
      (doc.context.lookup(second as PDFRef) as PDFDict).set(PARENT, middle);
      root.set(KIDS, doc.context.obj([first as PDFRef, middle]));
    });
    // pdf-lib alone overflows the stack reading page 2's size: its climb never stops.
    const alone = await PDFDocument.load(bytes);
    expect(() => alone.getPage(1).getSize()).toThrow(RangeError);
    const { widths, refs, output } = await convert(bytes);
    expect(widths).toEqual([100, 101]);
    expect(refs).toEqual(await pdfjsRefs(bytes));
    expect(await pageTexts(output)).toEqual(['Width100', 'Width101']);
    // The saved tree has no loop left: pdf-lib can now walk it on its own.
    expect((await PDFDocument.load(output)).getPages().map((page) => page.getWidth())).toEqual([100, 101]);
  });

  it('gives each page on a /Parent loop what pdf.js inherits for it, wherever it joins the loop', async () => {
    // root -> middle -> root, with a CropBox on root and a Rotate on middle. pdf.js climbs page 1
    // through root then middle, page 2 through middle then root, so both get both. Cutting the loop
    // leaves each page only the first node of its climb: they must have their values by then.
    const bytes = await damagedPdf(2, (doc, root, rootRef, [first, second]) => {
      const middle = doc.context.register(
        doc.context.obj({ Type: 'Pages', Parent: rootRef, Kids: [second as PDFRef], Count: 1, Rotate: 90 }),
      );
      (doc.context.lookup(second as PDFRef) as PDFDict).set(PARENT, middle);
      root.set(KIDS, doc.context.obj([first as PDFRef, middle]));
      root.set(PARENT, middle);
      root.set(PDFName.of('CropBox'), doc.context.obj([0, 0, 50, 60]));
    });
    const displayed = async (pdf: Uint8Array) => {
      const { source, close } = await open(pdf);
      const pages = [];
      for (let n = 1; n <= source.numPages; n++) {
        const { rotate, view } = await source.getPage(n);
        pages.push({ rotate, view });
      }
      await close();
      return pages;
    };
    const expected = [
      { rotate: 90, view: [0, 0, 50, 60] },
      { rotate: 90, view: [0, 0, 50, 60] },
    ];
    expect(await displayed(bytes)).toEqual(expected);
    const { source, editable, close } = await open(bytes);
    const pages = await pageList(source, editable);
    await close();
    expect(pages.map((page) => [page.getRotation().angle, page.getCropBox()])).toEqual([
      [90, { x: 0, y: 0, width: 50, height: 60 }],
      [90, { x: 0, y: 0, width: 50, height: 60 }],
    ]);
    // A sample cut from the file copies its pages, which climbs /Parent too.
    expect(await displayed(await extractPages(editable, pages, [0, 1]))).toEqual(expected);
    const { output } = await convert(bytes);
    expect(await displayed(output)).toEqual(expected);
    expect(await pageTexts(output)).toEqual(['Width100', 'Width101']);
  });

  it('ends the /Parent climb at a missing object or null, as pdf.js does', async () => {
    for (const parent of [PDFRef.of(999, 0), PDFNull]) {
      const bytes = await damagedPdf(2, (doc, _root, _rootRef, [, second]) => {
        (doc.context.lookup(second as PDFRef) as PDFDict).set(PARENT, parent);
      });
      const { widths, output } = await convert(bytes);
      expect(widths).toEqual([100, 101]);
      expect(await pageTexts(output)).toEqual(['Width100', 'Width101']);
    }
  });

  /**
   * Page 3 (object 6) sits under an untyped /Pages node (5) but its /Parent skips that node, so
   * pdf-lib's own walk never finds it; pdf.js does. Page 2 draws form Fm in render mode 3; page 3
   * draws the same form with `onG`.
   */
  const formOnHiddenPage = (onG: string) => {
    const box = '/MediaBox [0 0 612 792]';
    return rawPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
      `<< /Type /Page /Parent 2 0 R ${box} /Contents 7 0 R /Resources << >> >>`,
      `<< /Type /Page /Parent 2 0 R ${box} /Contents 8 0 R /Resources 10 0 R >>`,
      '<< /Kids [6 0 R] /Count 1 /Parent 2 0 R >>',
      `<< /Type /Page /Parent 2 0 R ${box} /Contents 9 0 R /Resources 10 0 R >>`,
      stream('q Q'),
      stream('3 Tr /Fm Do'),
      stream(onG),
      '<< /XObject << /Fm 11 0 R >> >>',
      stream(
        'BT /F1 24 Tf 72 700 Td (OnG) Tj ET',
        '/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 12 0 R >> >>',
      ),
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]);
  };

  it('keeps a form drawn visibly on a page that only pdf.js reaches', async () => {
    // Missing that visible use, the form analysis would strip the form and page 3 would lose text.
    const bytes = formOnHiddenPage('/Fm Do');
    expect((await pageTexts(bytes))[2]).toBe('OnG');
    expect((await pageTexts((await convert(bytes)).output))[2]).toBe('OnGWidth612');
  });

  it('gives the form analysis every page pdf.js shows, so text hidden everywhere goes', async () => {
    // Drawn invisibly on both pages: with every use seen, the form's old text is stripped. Given only
    // pdf-lib's pages, the analysis would meet page 3 unlisted and, failing closed, strip nothing.
    const bytes = formOnHiddenPage('3 Tr /Fm Do');
    expect((await pageTexts(bytes))[2]).toBe('OnG');
    expect((await pageTexts((await convert(bytes)).output))[2]).toBe('Width612');
  });

  it('reports a file without pages', async () => {
    const bytes = await damagedPdf(0, () => {});
    const { source, editable, close } = await open(bytes);
    await expect(pageList(source, editable)).rejects.toThrow('This PDF has no pages.');
    await close();
  });
});
