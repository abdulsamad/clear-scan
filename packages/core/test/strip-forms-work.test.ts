import { PDFDocument, PDFName, type PDFRef } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanPage, type FormMemo, prepareForms } from '../src/strip/page';

// Counts how many streams get tokenized, and lets a test act after a given number.
const calls = vi.hoisted(() => ({ count: 0, after: (_count: number) => {} }));
vi.mock('../src/strip/tokenizer', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/strip/tokenizer')>();
  return {
    ...original,
    stripInvisibleText: (...args: Parameters<typeof original.stripInvisibleText>) => {
      calls.after(++calls.count);
      return original.stripInvisibleText(...args);
    },
  };
});

/**
 * One scanned page and `kept` born-digital pages, each drawing its own vector form. With `shared`,
 * every page also draws one form whose text inherits the render mode (the scan in mode 3). With
 * `oneDictionary`, every page uses one resource dictionary that lists all the forms.
 */
async function doc(kept: number, { shared = false, oneDictionary = false } = {}) {
  const doc = await PDFDocument.create();
  const form = (content: string) =>
    doc.context.register(
      doc.context.flateStream(content, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 612, 792],
        Resources: doc.context.obj({}),
      }),
    );
  const footer = form('BT 72 20 Td (Footer) Tj ET');
  const vector = '10 20 m 30 40 l 50 60 l 70 80 l S\n'.repeat(300);
  const vectors = Array.from({ length: kept }, (_, i) => form(`${vector}BT /F1 9 Tf (label ${i}) Tj ET`));
  const all = doc.context.register(
    doc.context.obj({
      XObject: doc.context.obj({
        ...Object.fromEntries(vectors.map((ref, i) => [`Fm${i}`, ref])),
        ...(shared ? { Ft: footer } : {}),
      }),
    }),
  );
  const page = (content: string, xobjects: Record<string, PDFRef>) => {
    const leaf = doc.addPage([612, 792]).node;
    leaf.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
    leaf.set(
      PDFName.of('Resources'),
      oneDictionary ? all : doc.context.obj({ XObject: doc.context.obj(xobjects) }),
    );
    return leaf;
  };
  const footerOnly: Record<string, PDFRef> = shared ? { Ft: footer } : {};
  const scan = page(`q 612 0 0 792 0 0 cm Q BT 3 Tr (old) Tj ET ${shared ? '3 Tr /Ft Do' : ''}`, footerOnly);
  for (const [i, ref] of vectors.entries()) {
    page(`/Fm${i} Do ${shared ? '/Ft Do' : ''}`, { [`Fm${i}`]: ref, ...footerOnly });
  }
  return { pdf: doc, scan, leaves: () => doc.getPages().map((p) => p.node) };
}

describe('preparing forms only reads what the scanned pages need', () => {
  beforeEach(() => {
    calls.count = 0;
    calls.after = () => {};
  });

  it('reads no form when the scanned page draws none', async () => {
    const { pdf, scan, leaves } = await doc(50);
    const memo: FormMemo = new Map();
    await prepareForms(pdf, memo, leaves(), [scan]);
    expect(calls.count).toBe(1); // the scanned page's content, to see what it draws
  });

  it('reads no form the scanned page lists but does not draw', async () => {
    // One resource dictionary for every page, listing all 50 forms.
    const { pdf, scan, leaves } = await doc(50, { oneDictionary: true });
    const memo: FormMemo = new Map();
    await prepareForms(pdf, memo, leaves(), [scan]);
    expect(calls.count).toBe(1);
    // Cleaning still cleans every form the page lists, once each (as before forms were analysed).
    cleanPage(pdf, scan, memo);
    expect(calls.count).toBe(1 + 1 + 50);
  });

  it('reads the kept pages, but not their own forms, to find where a shared form is drawn', async () => {
    const { pdf, scan, leaves } = await doc(50, { shared: true });
    const memo: FormMemo = new Map();
    await prepareForms(pdf, memo, leaves(), [scan]);
    // The scanned page, the footer in both starting states, then all 51 pages: no vector form.
    expect(calls.count).toBe(1 + 2 + 51);
  });

  it('stops promptly when the job is cancelled', async () => {
    const { pdf, scan, leaves } = await doc(50, { shared: true });
    const controller = new AbortController();
    calls.after = (count) => {
      if (count === 10) controller.abort();
    };
    const prepared = prepareForms(pdf, new Map(), leaves(), [scan], { signal: controller.signal });
    await expect(prepared).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.count).toBe(10);
  });
});
