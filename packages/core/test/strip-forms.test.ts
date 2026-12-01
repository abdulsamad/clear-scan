import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPageLeaf,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { removeUnreachableObjects, saveCompact } from '../src/compact';
import { graftLayer } from '../src/graft';
import { openForEditing } from '../src/open';
import {
  cleanPage,
  decodeStream,
  type FormMemo,
  type PrepareFormsOptions,
  prepareForms,
} from '../src/strip/page';

const CONTENTS = PDFName.of('Contents');
const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');

interface Spec {
  content: string;
  /** Names of the forms its /XObject resource dictionary lists. */
  draws?: string[];
}

/** A document of pages and Form XObjects; forms refer to each other by name through their resources. */
async function build(pages: Spec[], forms: Record<string, Spec>) {
  const doc = await PDFDocument.create();
  const refs: Record<string, PDFRef> = {};
  for (const name of Object.keys(forms)) refs[name] = doc.context.nextRef();
  const resources = (draws: string[] = []) =>
    doc.context.obj({ XObject: doc.context.obj(Object.fromEntries(draws.map((n) => [n, refs[n]!]))) });
  for (const [name, spec] of Object.entries(forms)) {
    const form = doc.context.stream(spec.content, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 612, 792],
      Resources: resources(spec.draws),
    });
    doc.context.assign(refs[name]!, form);
  }
  for (const spec of pages) {
    const page = doc.addPage([612, 792]);
    page.node.set(CONTENTS, doc.context.register(doc.context.stream(spec.content)));
    page.node.set(RESOURCES, resources(spec.draws));
  }
  /** The form a page draws by following names through nested /XObject dictionaries. */
  const drawn = (pageIndex: number, ...names: string[]): PDFRef => {
    let resources = doc.getPage(pageIndex).node.Resources() as PDFDict;
    let ref: PDFRef | undefined;
    for (const name of names) {
      const xobjects = doc.context.lookup(resources.get(XOBJECT)) as PDFDict;
      ref = xobjects.get(PDFName.of(name)) as PDFRef;
      const form = doc.context.lookup(ref) as PDFStream;
      resources = doc.context.lookup(form.dict.get(RESOURCES)) as PDFDict;
    }
    return ref as PDFRef;
  };
  /** The content of the form a page draws at that path. */
  const text = (pageIndex: number, ...names: string[]) =>
    new TextDecoder().decode(decodeStream(doc.context.lookup(drawn(pageIndex, ...names))) ?? undefined);
  /** Prepares, then cleans the given pages in order sharing one memo, as assembly does. */
  const cleanWith = async (options: PrepareFormsOptions, ...indices: number[]) => {
    const memo: FormMemo = new Map();
    const leaves = doc.getPages().map((page) => page.node);
    await prepareForms(
      doc,
      memo,
      leaves,
      indices.map((i) => leaves[i]!),
      options,
    );
    for (const i of indices) cleanPage(doc, doc.getPage(i).node, memo);
  };
  const clean = (...indices: number[]) => cleanWith({}, ...indices);
  return { doc, refs, drawn, text, clean, cleanWith };
}

/** A page and everything reachable from it as text (streams decoded, /Parent not followed). */
function pageGraph(doc: PDFDocument, pageIndex: number): string {
  const seen = new Set<string>();
  const show = (object: PDFObject | undefined): string => {
    if (object instanceof PDFRef) {
      if (seen.has(object.toString())) return object.toString();
      seen.add(object.toString());
      return `${object.toString()}=${show(doc.context.lookup(object))}`;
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

describe('cleanPage and Form XObjects', () => {
  it('strips invisible text from forms nested in forms', async () => {
    const { text, clean } = await build([{ content: '/Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT 3 Tr (Outer) Tj ET /Fm1 Do', draws: ['Fm1'] },
      Fm1: { content: 'BT 3 Tr (Inner) Tj ET /Fm2 Do', draws: ['Fm2'] },
      Fm2: { content: 'BT 3 Tr (Deepest) Tj ET BT 0 Tr (Visible) Tj ET' },
    });
    await clean(0);
    expect(text(0, 'Fm0')).not.toContain('Outer');
    expect(text(0, 'Fm0', 'Fm1')).not.toContain('Inner');
    expect(text(0, 'Fm0', 'Fm1', 'Fm2')).not.toContain('Deepest');
    expect(text(0, 'Fm0', 'Fm1', 'Fm2')).toContain('(Visible) Tj');
  });

  it('copies a form whose nested form changes, and leaves the originals alone', async () => {
    const { refs, drawn, clean } = await build([{ content: '/Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'q /Fm1 Do Q', draws: ['Fm1'] },
      Fm1: { content: 'BT 3 Tr (Inner) Tj ET' },
    });
    const original = { Fm0: refs.Fm0!.toString(), Fm1: refs.Fm1!.toString() };
    await clean(0);
    expect(drawn(0, 'Fm0')).not.toBe(refs.Fm0);
    expect(drawn(0, 'Fm0', 'Fm1')).not.toBe(refs.Fm1);
    expect(original).toEqual({ Fm0: refs.Fm0!.toString(), Fm1: refs.Fm1!.toString() });
  });

  it('strips text a form draws in the invisible render mode it inherits', async () => {
    const { text, clean } = await build([{ content: '3 Tr /Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT (Inherited) Tj ET' },
    });
    await clean(0);
    expect(text(0, 'Fm0')).not.toContain('Inherited');
  });

  it('follows the inherited render mode through nested forms', async () => {
    const { text, clean } = await build([{ content: 'q 3 Tr /Fm0 Do Q', draws: ['Fm0'] }], {
      Fm0: { content: 'q /Fm1 Do Q', draws: ['Fm1'] },
      Fm1: { content: 'BT (Deep) Tj ET' },
    });
    await clean(0);
    expect(text(0, 'Fm0', 'Fm1')).not.toContain('Deep');
  });

  it('follows a form without resources through every resource dictionary it is drawn with', async () => {
    // F has no resources: its /D resolves in the dictionary of the page drawing it. Page 2 is read
    // first and has no D; only page 1's dictionary leads F to D, drawn there in mode 3.
    const { doc, refs, text, clean } = await build(
      [
        { content: '/F Do', draws: ['F', 'D'] },
        { content: '/F Do', draws: ['F'] },
      ],
      {
        F: { content: 'q 3 Tr /D Do Q' },
        D: { content: 'BT (ThroughSecondDictionary) Tj ET' },
      },
    );
    (doc.context.lookup(refs.F!) as PDFStream).dict.delete(RESOURCES);
    await clean(0, 1);
    expect(text(0, 'D')).not.toContain('ThroughSecondDictionary');
  });

  it('keeps the render mode across BT/ET, like a Tr inside an invisible text object', async () => {
    const { text, clean } = await build([{ content: 'BT 3 Tr (Page) Tj ET /Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT (Form) Tj ET' },
    });
    await clean(0);
    expect(text(0, 'Fm0')).not.toContain('Form');
  });

  it.each([
    ['Q restores the visible mode', 'q 3 Tr Q /Fm0 Do'],
    ['the form is also drawn visibly on the same page', '3 Tr /Fm0 Do 0 Tr /Fm0 Do'],
    ['the visible mode is set again', '3 Tr 0 Tr /Fm0 Do'],
  ])('keeps inherited text that is visible: %s', async (_, content) => {
    const { text, clean } = await build([{ content, draws: ['Fm0'] }], {
      Fm0: { content: 'BT (Seen) Tj ET' },
    });
    await clean(0);
    expect(text(0, 'Fm0')).toContain('(Seen) Tj');
  });

  it('keeps inherited text when another page draws the form visibly, even if that page is not cleaned', async () => {
    const { text, clean } = await build(
      [
        { content: '3 Tr /Fm0 Do', draws: ['Fm0'] },
        { content: '/Fm0 Do', draws: ['Fm0'] },
      ],
      { Fm0: { content: 'BT (Shared) Tj ET BT 3 Tr (Hidden) Tj ET' } },
    );
    await clean(0);
    expect(text(0, 'Fm0')).toContain('(Shared) Tj');
    // Text the form itself makes invisible goes either way.
    expect(text(0, 'Fm0')).not.toContain('Hidden');
  });

  it('keeps inherited text of a form also used somewhere it was not seen being drawn', async () => {
    const { doc, refs, text, clean } = await build([{ content: '3 Tr /Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT (Appearance) Tj ET' },
    });
    // The same form is an annotation's appearance, drawn with the default (visible) render mode.
    const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 10, 10] });
    annot.set(PDFName.of('AP'), doc.context.obj({ N: refs.Fm0! }));
    doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
    await clean(0);
    expect(text(0, 'Fm0')).toContain('(Appearance) Tj');
  });

  it('leaves a page kept as is, and the nested forms it draws, untouched', async () => {
    const { doc, refs, drawn, text, clean } = await build(
      [
        { content: 'BT /F0 11 Tf 50 740 Td (Digital body text) Tj ET /Fm0 Do', draws: ['Fm0'] },
        { content: '3 Tr /Fm0 Do', draws: ['Fm0'] },
      ],
      {
        Fm0: { content: 'q /Fm1 Do Q', draws: ['Fm1'] },
        Fm1: {
          content: 'q BT 0 Tr (Footer) Tj ET Q q BT 3 Tr (Keywords) Tj ET Q /Fm2 Do',
          draws: ['Fm2'],
        },
        Fm2: { content: 'BT (Inherits) Tj ET' },
      },
    );
    const kept = pageGraph(doc, 0);
    await clean(1); // page 0 is kept as is (born-digital)

    expect(pageGraph(doc, 0)).toBe(kept);
    expect(drawn(0, 'Fm0')).toBe(refs.Fm0);
    expect(text(0, 'Fm0', 'Fm1')).toContain('(Keywords) Tj');
    // The scan draws cleaned copies: the hidden keywords go, visible text and Fm2 (visible on the
    // kept page) stay.
    expect(drawn(1, 'Fm0')).not.toBe(refs.Fm0);
    expect(text(1, 'Fm0', 'Fm1')).toContain('(Footer) Tj');
    expect(text(1, 'Fm0', 'Fm1')).not.toContain('Keywords');
    expect(text(1, 'Fm0', 'Fm1', 'Fm2')).toContain('(Inherits) Tj');
  });

  it('does not loop on forms that draw themselves', async () => {
    const { drawn, text, clean } = await build([{ content: '3 Tr /Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT (Zero) Tj ET /Fm1 Do /Fm0 Do', draws: ['Fm0', 'Fm1'] },
      Fm1: { content: 'BT 3 Tr (One) Tj ET /Fm0 Do', draws: ['Fm0'] },
    });
    await clean(0);
    expect(text(0, 'Fm0')).not.toContain('Zero');
    expect(text(0, 'Fm0', 'Fm1')).not.toContain('One');
    // The copies point at each other, not back at the originals.
    expect(drawn(0, 'Fm0', 'Fm0')).toBe(drawn(0, 'Fm0'));
    expect(drawn(0, 'Fm0', 'Fm1', 'Fm0')).toBe(drawn(0, 'Fm0'));
  });

  it('handles forms nested deeper than the call stack allows', async () => {
    const forms: Record<string, Spec> = {};
    const depth = 20_000;
    for (let i = 0; i < depth; i++) {
      forms[`F${i}`] =
        i + 1 < depth ? { content: `/F${i + 1} Do`, draws: [`F${i + 1}`] } : { content: 'BT (Bottom) Tj ET' };
    }
    const { text, clean } = await build([{ content: '3 Tr /F0 Do', draws: ['F0'] }], forms);
    await clean(0);
    expect(text(0, ...Object.keys(forms))).not.toContain('Bottom');
  });

  it('stops looking for inherited invisible text after too many draws, and cleans the rest', async () => {
    const page = (draws: number) => ({ content: `3 Tr ${'/Fm0 Do '.repeat(draws)}`, draws: ['Fm0', 'Fm1'] });
    const forms = {
      Fm0: { content: 'BT (Inherited) Tj ET' },
      Fm1: { content: 'BT 3 Tr (Explicit) Tj ET' },
    };
    // One budget for both walks: the page's draws are followed once to find its forms, once for uses.
    const drawLimit = 10;
    const within = await build([page(5)], forms);
    await within.cleanWith({ drawLimit }, 0);
    expect(within.text(0, 'Fm0')).not.toContain('Inherited');

    const over = await build([page(6)], forms);
    await over.cleanWith({ drawLimit }, 0);
    expect(over.text(0, 'Fm0')).toContain('(Inherited) Tj');
    expect(over.text(0, 'Fm1')).not.toContain('Explicit');
  });

  it('counts the draws followed while finding the forms a page draws against the same budget', async () => {
    // G draws many names that lead to no form the page's text depends on: only the first walk, which
    // finds what the scanned page draws, follows them. The walk for uses skips G.
    const spec = { content: '3 Tr /D Do /G Do /X Do', draws: ['D', 'G', 'X'] };
    const forms = {
      D: { content: 'BT (Inherited) Tj ET' },
      G: { content: '/I Do '.repeat(20) },
      X: { content: 'BT 3 Tr (Explicit) Tj ET' },
    };
    const unlimited = await build([spec], forms);
    await unlimited.clean(0);
    expect(unlimited.text(0, 'D')).not.toContain('Inherited');

    const capped = await build([spec], forms);
    await capped.cleanWith({ drawLimit: 10 }, 0);
    expect(capped.text(0, 'D')).toContain('(Inherited) Tj');
    expect(capped.text(0, 'X')).not.toContain('Explicit');
  });

  it('leaves a nested form it cannot decode alone, and still cleans the page', async () => {
    const { doc, refs, drawn, text, clean } = await build([{ content: '/Fm0 Do', draws: ['Fm0'] }], {
      Fm0: { content: 'BT 3 Tr (Outer) Tj ET q /Fm1 Do Q', draws: ['Fm1'] },
      Fm1: { content: '' },
    });
    const corrupt = PDFRawStream.of(
      doc.context.obj({ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10], Filter: 'FlateDecode' }),
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    );
    doc.context.assign(refs.Fm1!, corrupt);
    expect(decodeStream(corrupt)).toBeNull();
    await clean(0);
    expect(text(0, 'Fm0')).not.toContain('Outer');
    expect(drawn(0, 'Fm0', 'Fm1')).toBe(refs.Fm1);
  });

  it('strips nothing inherited when the document holds a page it was not told about', async () => {
    const { doc, text } = await build(
      [
        { content: '3 Tr /Fm0 Do', draws: ['Fm0'] },
        { content: '/Fm0 Do', draws: ['Fm0'] },
      ],
      { Fm0: { content: 'BT (OnBothPages) Tj ET' } },
    );
    // Both pages draw through one resource dictionary, so the walk of page 1 accounts for the entry.
    doc.getPage(1).node.set(RESOURCES, doc.getPage(0).node.get(RESOURCES)!);
    // As if the page list pdf.js shows had a page pdf-lib's tree walk missed: page 2 is not listed.
    const memo: FormMemo = new Map();
    const first = doc.getPage(0).node;
    await prepareForms(doc, memo, [first], [first]);
    cleanPage(doc, first, memo);
    expect(text(0, 'Fm0')).toContain('(OnBothPages) Tj');
  });
});

/** A one-page text-only layer like Tesseract's. */
async function layerPdf(word: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.node.set(
    CONTENTS,
    doc.context.register(doc.context.stream(`BT /F1 12 Tf 3 Tr 72 700 Td (${word}) Tj ET`)),
  );
  return doc.save();
}

describe('inherited invisible text through graftLayer, in pipeline order', () => {
  type Where = 'each page' | 'the /Pages node' | 'one shared Resources object';

  /** n pages; page i draws `3 Tr /Fm<i> Do`; Fm<i> shows (Hidden<i>) without a Tr of its own. */
  async function sharedDoc(n: number, where: Where) {
    const doc = await PDFDocument.create();
    const forms: PDFRef[] = [];
    for (let i = 0; i < n; i++) {
      const form = doc.context.stream(`BT 72 700 Td (Hidden${i}) Tj ET`, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 612, 792],
        Resources: doc.context.obj({}),
      });
      forms.push(doc.context.register(form));
    }
    const all = doc.context.obj(Object.fromEntries(forms.map((ref, i) => [`Fm${i}`, ref])));
    const shared = doc.context.register(doc.context.obj({ XObject: all }));
    for (let i = 0; i < n; i++) {
      const page = doc.addPage([612, 792]);
      page.node.set(CONTENTS, doc.context.register(doc.context.stream(`3 Tr /Fm${i} Do`)));
      if (where === 'each page') {
        page.node.set(RESOURCES, doc.context.obj({ XObject: doc.context.obj({ [`Fm${i}`]: forms[i]! }) }));
      } else if (where === 'one shared Resources object') {
        page.node.set(RESOURCES, shared);
      } else {
        page.node.delete(RESOURCES);
      }
    }
    if (where === 'the /Pages node') doc.catalog.Pages().set(RESOURCES, shared);
    const drawnText = (i: number) => {
      const resources = doc.getPage(i).node.Resources() as PDFDict;
      const ref = (doc.context.lookup(resources.get(XOBJECT)) as PDFDict).get(PDFName.of(`Fm${i}`));
      return new TextDecoder().decode(decodeStream(doc.context.lookup(ref)) ?? undefined);
    };
    return { doc, drawnText };
  }

  it.each<Where>(['each page', 'the /Pages node', 'one shared Resources object'])(
    'strips it when the resources are on %s',
    async (where) => {
      const { doc, drawnText } = await sharedDoc(3, where);
      const memo: FormMemo = new Map();
      const leaves = doc.getPages().map((page) => page.node);
      await prepareForms(doc, memo, leaves, leaves);
      for (let i = 0; i < 3; i++)
        await graftLayer(doc, doc.getPage(i), await layerPdf(`New${i}`), 0, 0, memo);
      expect([0, 1, 2].map((i) => drawnText(i).includes(`Hidden${i}`))).toEqual([false, false, false]);
    },
  );

  it.each<Where>(['each page', 'the /Pages node', 'one shared Resources object'])(
    'strips it on the one OCR page only when the resources are on %s',
    async (where) => {
      const { doc, drawnText } = await sharedDoc(3, where);
      const memo: FormMemo = new Map();
      const leaves = doc.getPages().map((page) => page.node);
      await prepareForms(doc, memo, leaves, [leaves[0]!]);
      await graftLayer(doc, doc.getPage(0), await layerPdf('New0'), 0, 0, memo);
      // The kept pages still draw their originals.
      expect([0, 1, 2].map((i) => drawnText(i).includes(`Hidden${i}`))).toEqual([false, true, true]);
    },
  );

  type Use =
    'none' | 'a nested form with its own resources' | 'a nested form without resources' | 'an annotation';

  it.each<Use>([
    'none',
    'a nested form with its own resources',
    'a nested form without resources',
    'an annotation',
  ])('keeps it when a kept page draws the form visibly through %s', async (use) => {
    const doc = await PDFDocument.create();
    const formOf = (content: string, resources?: PDFDict) =>
      doc.context.register(
        doc.context.stream(content, {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [0, 0, 612, 792],
          ...(resources ? { Resources: resources } : {}),
        }),
      );
    const xobjectsWith = (entries: Record<string, PDFRef>) =>
      doc.context.obj({ XObject: doc.context.obj(entries) });
    const d = formOf('BT 72 700 Td (InheritsMode) Tj ET', doc.context.obj({}));
    const ocr = doc.addPage([612, 792]);
    ocr.node.set(CONTENTS, doc.context.register(doc.context.stream('3 Tr /D Do')));
    ocr.node.set(RESOURCES, xobjectsWith({ D: d }));
    const kept = doc.addPage([612, 792]);
    let content = 'q Q';
    let xobjects: Record<string, PDFRef> = {};
    if (use === 'a nested form with its own resources') {
      xobjects = { F: formOf('q /D Do Q', xobjectsWith({ D: d })) };
      content = '/F Do';
    } else if (use === 'a nested form without resources') {
      xobjects = { F: formOf('q /D Do Q'), D: d }; // draws with the page's resources
      content = '/F Do';
    } else if (use === 'an annotation') {
      const g = formOf('/D Do', xobjectsWith({ D: d }));
      const ap = formOf('/G Do', xobjectsWith({ G: g }));
      const annot = doc.context.obj({
        Type: 'Annot',
        Subtype: 'Stamp',
        Rect: [0, 0, 612, 792],
        AP: { N: ap },
      });
      kept.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
    }
    kept.node.set(CONTENTS, doc.context.register(doc.context.stream(content)));
    kept.node.set(RESOURCES, xobjectsWith(xobjects));

    const memo: FormMemo = new Map();
    const leaves = doc.getPages().map((page) => page.node);
    await prepareForms(doc, memo, leaves, [leaves[0]!]);
    await graftLayer(doc, doc.getPage(0), await layerPdf('New0'), 0, 0, memo);
    const decode = (ref: PDFObject | undefined) =>
      new TextDecoder().decode(decodeStream(doc.context.lookup(ref)) ?? undefined);
    const onOcrPage = (doc.context.lookup((ocr.node.Resources() as PDFDict).get(XOBJECT)) as PDFDict).get(
      PDFName.of('D'),
    );
    expect(decode(onOcrPage).includes('InheritsMode')).toBe(use !== 'none');
    expect(decode(d)).toContain('InheritsMode');
  });

  it('keeps visible text on a page that pdf-lib does not find in a damaged page tree', async () => {
    const input = damagedTree();
    const before = await pageTexts(input);
    const doc = await openForEditing(input);
    const memo: FormMemo = new Map();
    // The forms are analysed with pdf-lib's view of the pages, which misses G...
    const leaves = doc.getPages().map((page) => page.node);
    expect(leaves).toHaveLength(2);
    await prepareForms(doc, memo, leaves, leaves);
    for (let i = 0; i < leaves.length; i++)
      await graftLayer(doc, doc.getPage(i), await layerPdf(`New${i}`), 0, 0, memo);
    // ...but G is cleaned too, as a page list built from pdf.js's view would have it.
    const g = doc.context.lookup(PDFRef.of(6, 0)) as PDFPageLeaf;
    const resources = (g.Resources() as PDFDict).clone(doc.context);
    resources.set(XOBJECT, (doc.context.lookup(resources.get(XOBJECT)) as PDFDict).clone(doc.context));
    g.set(RESOURCES, resources);
    cleanPage(doc, g, memo);
    removeUnreachableObjects(doc);
    const after = await pageTexts(await saveCompact(doc));
    expect(before[2]).toBe('VisibleOnG');
    expect(after[2]).toContain('VisibleOnG');
  });
});

/**
 * Three pages for pdf.js; pdf-lib's tree walk misses the third (G: its /Pages node has no /Type and
 * G's /Parent is wrong). W draws form Fm invisibly (`3 Tr`); G draws it visibly.
 */
function damagedTree(): Uint8Array {
  let text = '%PDF-1.7\n';
  const offsets: number[] = [];
  const obj = (num: number, body: string) => {
    offsets[num] = text.length;
    text += `${num} 0 obj\n${body}\nendobj\n`;
  };
  const stream = (s: string, extra = '') => `<< ${extra} /Length ${s.length} >>\nstream\n${s}\nendstream`;
  const box = '/MediaBox [0 0 612 792]';
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R ${box} /Contents 10 0 R /Resources << >> >>`);
  obj(4, `<< /Type /Page /Parent 2 0 R ${box} /Contents 11 0 R /Resources 20 0 R >>`);
  obj(5, '<< /Kids [6 0 R] /Count 1 /Parent 2 0 R >>');
  obj(6, `<< /Type /Page /Parent 2 0 R ${box} /Contents 12 0 R /Resources 20 0 R >>`);
  obj(10, stream('q Q'));
  obj(11, stream('3 Tr /Fm Do'));
  obj(12, stream('/Fm Do'));
  obj(20, '<< /XObject << /Fm 21 0 R >> >>');
  obj(
    21,
    stream(
      'BT /F1 24 Tf 72 700 Td (VisibleOnG) Tj ET',
      '/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /F1 22 0 R >> >>',
    ),
  );
  obj(22, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const xref = text.length;
  text += 'xref\n0 23\n0000000000 65535 f \n';
  for (let n = 1; n <= 22; n++) {
    const offset = offsets[n];
    text += offset === undefined ? '0000000000 65535 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  text += `trailer\n<< /Size 23 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Each page's text as pdf.js extracts it. */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const out: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    out.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }
  await task.destroy();
  return out;
}
