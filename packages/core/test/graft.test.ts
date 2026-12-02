import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  type PDFObject,
  PDFRef,
  PDFStream,
  StandardFonts,
} from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { removeUnreachableObjects } from '../src/compact';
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
  new TextDecoder().decode(decodeStream(doc.context.lookup(form)) ?? undefined);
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
      const first = await graftLayer(doc, doc.getPage(0), await layerPdf('Alpha'), 0, 0, forms);
      const second = await graftLayer(doc, doc.getPage(1), await layerPdf('Bravo'), 0, 0, forms);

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

/**
 * A page and everything it draws with, as text: its dictionary, its resources (inherited too) and
 * every object reachable from them (streams decoded), not following /Parent. Equal before and after
 * means untouched.
 */
function pageGraph(doc: PDFDocument, pageIndex: number): string {
  const seen = new Set<string>();
  const show = (object: PDFObject | undefined): string => {
    if (object instanceof PDFRef) {
      const key = object.toString();
      if (seen.has(key)) return key;
      seen.add(key);
      return `${key}=${show(doc.context.lookup(object))}`;
    }
    if (object instanceof PDFStream) {
      return `${show(object.dict)} stream(${new TextDecoder().decode(decodeStream(object) ?? undefined)})`;
    }
    if (object instanceof PDFDict) {
      const entries = object.entries().filter(([key]) => key.toString() !== '/Parent');
      return `<<${entries.map(([key, value]) => `${key.toString()} ${show(value)}`).join(' ')}>>`;
    }
    if (object instanceof PDFArray) return `[${object.asArray().map(show).join(' ')}]`;
    return String(object);
  };
  const page = doc.getPage(pageIndex);
  return `${show(page.ref)} resources ${show(page.node.Resources())}`;
}

type FormSharing = 'own resources' | Sharing;

/**
 * Page 1 is born-digital (kept as is), page 2 is a scan; both draw one footer form that holds a
 * visible line and hidden keywords, like a template footer.
 */
async function keptAndScannedDoc(sharing: FormSharing): Promise<{ doc: PDFDocument; footer: PDFRef }> {
  const doc = await PDFDocument.create();
  const fonts = doc.context.obj({});
  fonts.set(
    PDFName.of('F0'),
    doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })),
  );
  const footer = doc.context.register(
    doc.context.stream(
      'BT /F0 9 Tf 0 Tr 72 20 Td (Visible footer) Tj 3 Tr 0 -10 Td (Zanzibar keywords) Tj ET',
      {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 612, 60],
        Resources: doc.context.obj({ Font: fonts }),
      },
    ),
  );
  const scan = doc.context.register(
    doc.context.stream(new Uint8Array([128]), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 1,
      Height: 1,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
    }),
  );
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  const contents = [
    'BT /F0 11 Tf 50 740 Td (Digital body text) Tj ET /Ft Do',
    'q 612 0 0 792 0 0 cm /Im0 Do Q /Ft Do',
  ];
  for (const [i, page] of pages.entries()) {
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(contents[i] ?? '')));
  }
  const resources = (withScan: boolean) => {
    const xobjects = doc.context.obj({});
    xobjects.set(PDFName.of('Ft'), footer);
    if (withScan) xobjects.set(PDFName.of('Im0'), scan);
    return doc.context.obj({ Font: fonts, XObject: xobjects });
  };
  if (sharing === 'own resources') {
    for (const [i, page] of pages.entries()) page.node.set(RESOURCES, resources(i === 1));
  } else if (sharing === 'one XObject dictionary') {
    const xobjects = resources(true).get(XOBJECT);
    for (const page of pages) page.node.set(RESOURCES, doc.context.obj({ Font: fonts, XObject: xobjects }));
  } else {
    const shared = doc.context.register(resources(true));
    for (const page of pages) {
      if (sharing === 'one Resources object') page.node.set(RESOURCES, shared);
      else page.node.delete(RESOURCES);
    }
    if (sharing === 'Resources inherited from /Pages') doc.catalog.Pages().set(RESOURCES, shared);
  }
  return { doc, footer };
}

const formOf = (doc: PDFDocument, pageIndex: number, name: string) => {
  const resources = doc.getPage(pageIndex).node.Resources() as PDFDict;
  return (doc.context.lookup(resources.get(XOBJECT)) as PDFDict).get(PDFName.of(name)) as PDFRef;
};

describe('graftLayer next to pages kept as is', () => {
  it.each<FormSharing>([
    'own resources',
    'one Resources object',
    'Resources inherited from /Pages',
    'one XObject dictionary',
  ])('leaves a form shared with a kept page untouched when pages use %s', async (sharing) => {
    const { doc, footer } = await keptAndScannedDoc(sharing);
    const kept = pageGraph(doc, 0);
    await graftLayer(doc, doc.getPage(1), await layerPdf('Bravo'), 0, 0, new Map());

    // The kept page and everything it draws are exactly as they were.
    expect(pageGraph(doc, 0)).toBe(kept);
    expect(formOf(doc, 0, 'Ft')).toBe(footer);
    // The scan draws a cleaned copy instead: the same visible footer, no hidden keywords.
    const cleaned = formOf(doc, 1, 'Ft');
    expect(cleaned).not.toBe(footer);
    expect(text(doc, cleaned)).toContain('(Visible footer) Tj');
    expect(text(doc, cleaned)).not.toContain('Zanzibar');

    // Saved and reopened, the kept page still has its keywords.
    removeUnreachableObjects(doc);
    const reopened = await PDFDocument.load(await doc.save());
    expect(text(reopened, formOf(reopened, 0, 'Ft'))).toContain('(Zanzibar keywords) Tj');
    expect(text(reopened, formOf(reopened, 1, 'Ft'))).not.toContain('Zanzibar');
  });

  it('makes one cleaned copy for all scanned pages, and drops the original once no page draws it', async () => {
    const { doc, footer } = await keptAndScannedDoc('one Resources object');
    const forms: FormMemo = new Map();
    await graftLayer(doc, doc.getPage(0), await layerPdf('Alpha'), 0, 0, forms);
    await graftLayer(doc, doc.getPage(1), await layerPdf('Bravo'), 0, 0, forms);

    const cleaned = formOf(doc, 0, 'Ft');
    expect(cleaned).not.toBe(footer);
    expect(formOf(doc, 1, 'Ft')).toBe(cleaned);
    removeUnreachableObjects(doc);
    expect(doc.context.lookup(footer)).toBeUndefined();
    expect(doc.context.lookup(cleaned)).toBeDefined();
  });

  it('leaves a /Contents array shared with a kept page untouched', async () => {
    const { doc } = await keptAndScannedDoc('one Resources object');
    // Both pages draw the same streams through one indirect array (as identical pages may).
    const contents = doc.context.obj([doc.getPage(1).node.get(PDFName.of('Contents')) as PDFRef]);
    const shared = doc.context.register(contents);
    for (const page of doc.getPages()) page.node.set(PDFName.of('Contents'), shared);
    const kept = pageGraph(doc, 0);
    await graftLayer(doc, doc.getPage(1), await layerPdf('Bravo'), 0, 0, new Map());

    expect(pageGraph(doc, 0)).toBe(kept);
    expect(contents.size()).toBe(1);
  });
});

describe('graftLayer on turned pages', () => {
  /**
   * Two lines of three invisible words, each word placed by Td and given its own horizontal stretch
   * (Tz), as Tesseract writes them, on a page of `size`.
   */
  async function stretchedWords(size: [number, number]): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage(size);
    page.node.setFontDictionary(PDFName.of('F1'), (await doc.embedFont(StandardFonts.Helvetica)).ref);
    const lines = [
      ['quick ', 'brown ', 'fox '],
      ['jumps ', 'over ', 'dogs '],
    ];
    const shows = lines.map((words, i) =>
      [
        `1 0 0 1 72 ${400 - 20 * i} Tm`,
        ...words.map((w, k) => `${k ? '60 0 Td ' : ''}${80 + 15 * k} Tz (${w}) Tj`),
      ].join(' '),
    );
    const content = `BT /F1 12 Tf 3 Tr ${shows.join(' ')} ET`;
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
    return doc.save();
  }

  // pdf.js reads text as tilted unless its matrix is exactly a quarter turn (a cosine of 6e-17 is
  // not 0), and on tilted text it takes each change of stretch for a new line: Firefox copied every
  // word of a turned page onto a line of its own.
  it.each([0, 90, 180, 270])('keeps each line of words together for pdf.js at /Rotate %i', async (rotate) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.node.set(PDFName.of('Rotate'), PDFNumber.of(rotate));
    const layer = await stretchedWords(rotate % 180 ? [792, 612] : [612, 792]);
    await graftLayer(doc, page, layer, 0, 0, new Map());

    const pdf = await getDocument({ data: await doc.save(), verbosity: 0 }).promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
    expect(text.trim()).toBe('quick brown fox\njumps over dogs');
  });
});
