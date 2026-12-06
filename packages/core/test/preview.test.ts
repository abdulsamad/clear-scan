// openPreview's readText in Node, on real pdf.js (legacy build): the text of a page not on screen, as
// its text layer would hold it (ADR 49).
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it, vi } from 'vitest';
import type { OcrAssets } from '../src/pipeline';
import { openPreview } from '../src/preview';

vi.mock('../src/open', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/open')>()),
  openForRendering: (bytes: Uint8Array) => getDocument({ data: bytes, verbosity: 0 }),
}));

const options = {
  assets: {} as OcrAssets,
  createCanvas: () => {
    throw new Error('not drawn in these tests');
  },
};

/** Two lines of visible text; a word in marked content, as tagged PDFs have; and a page without text. */
async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('The quick brown fox', { x: 72, y: 700, size: 14, font });
  page.drawText('jumps over the dog', { x: 72, y: 680, size: 14, font });
  const tagged = doc.addPage([612, 792]);
  tagged.node.set(
    PDFName.of('Resources'),
    doc.context.obj({
      Font: {
        F1: doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })),
      },
    }),
  );
  tagged.node.set(
    PDFName.of('Contents'),
    doc.context.register(
      doc.context.stream(
        '/P <</MCID 0>> BDC BT /F1 12 Tf 72 700 Td (Tagged) Tj ET EMC ' +
          '/Artifact BMC BT /F1 12 Tf 72 680 Td (Footer) Tj ET EMC',
      ),
    ),
  );
  doc.addPage([612, 792]);
  return doc.save();
}

/** The layer's text as built from pdf.js's items by hand: each run, and a line break after a line's last. */
async function layerText(bytes: Uint8Array, page: number): Promise<string> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const { items } = await (
    await (await task.promise).getPage(page)
  ).getTextContent({ includeMarkedContent: true, disableNormalization: true });
  await task.destroy();
  return items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
}

describe('readText', () => {
  it("gives each page's text as its layer holds it, lines ending in a line break", async () => {
    const bytes = await samplePdf();
    const preview = await openPreview(bytes.slice(), options);
    try {
      expect(await preview.readText(0)).toBe('The quick brown fox\njumps over the dog');
      expect(await preview.readText(0)).toBe(await layerText(bytes, 1));
      // Marked content groups runs and adds no text; an artifact's text is kept, as the layer keeps it.
      expect(await preview.readText(1)).toBe('Tagged\nFooter');
      expect(await preview.readText(1)).toBe(await layerText(bytes, 2));
      expect(await preview.readText(2)).toBe('');
    } finally {
      await preview.close();
    }
  });

  it("reads a result's pages the same way", async () => {
    const bytes = await samplePdf();
    const preview = await openPreview(bytes.slice(), options);
    try {
      const result = await preview.openResult(bytes.slice());
      expect(result.pageCount).toBe(3);
      expect(await result.readText(0)).toBe(await preview.readText(0));
    } finally {
      await preview.close();
    }
  });

  it('stops when asked, and once closed', async () => {
    const preview = await openPreview((await samplePdf()).slice(), options);
    const stop = new AbortController();
    stop.abort();
    await expect(preview.readText(0, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const result = await preview.openResult((await samplePdf()).slice());
    await preview.close();
    await expect(preview.readText(0)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(result.readText(0)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
