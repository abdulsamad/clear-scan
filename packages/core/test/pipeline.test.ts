// ocrPdf end to end in Node: real pdf.js (legacy build), classification and assembly; the engine
// download, rendering and Tesseract are stand-ins, so a page's recognition can be made to fail.
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Recognition, TesseractWorker } from '../src/engine/tesseract';
import { ocrPdf, type OcrAssets } from '../src/pipeline';

const engine = vi.hoisted(() => ({
  recognize: vi.fn(),
  startWorkers: vi.fn(),
  stopWorker: vi.fn(),
}));

vi.mock('../src/engine/tesseract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/tesseract')>()),
  ...engine,
}));
vi.mock('../src/prepare', () => ({ prepareEngine: async () => [] }));
vi.mock('../src/render', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/render')>()),
  // The page number stands in for the image, so recognize knows which page it reads.
  renderPage: async (_doc: unknown, pageNumber: number) => ({ image: pageNumber, dpi: 300 }),
}));
vi.mock('../src/open', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/open')>()),
  openForRendering: (bytes: Uint8Array) => getDocument({ data: bytes, verbosity: 0 }),
}));

const assets = {} as OcrAssets;
const createCanvas = () => {
  throw new Error('not drawn in these tests');
};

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

/** Blank pages: nothing to keep, so every one is read. */
async function scannedPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pages; n++) doc.addPage([612, 792]);
  return doc.save();
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const texts = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  await task.destroy();
  return texts;
}

/** Workers are plain objects; `recognize` reads page n as "Page<n>", except the pages in `failing`. */
function fakeEngine(failing: Map<number, Error>) {
  let made = 0;
  engine.startWorkers.mockImplementation(async (count: number) =>
    Array.from({ length: count }, () => ({ id: ++made }) as unknown as TesseractWorker),
  );
  engine.stopWorker.mockResolvedValue(undefined);
  engine.recognize.mockImplementation(
    async (_worker: TesseractWorker, page: number): Promise<Recognition> => {
      const error = failing.get(page);
      if (error) throw error;
      return {
        text: `Page${page}`,
        layerPdf: await layerPdf(`Page${page}`),
        confidence: 90,
        skew: 0,
        rotation: 0,
      };
    },
  );
}

describe('ocrPdf when a page fails (ADR 28)', () => {
  afterEach(() => vi.clearAllMocks());

  it('delivers the other pages and keeps the failed one as it was', async () => {
    const cause = new Error('RuntimeError: Aborted(). Build with -sASSERTIONS for more info.');
    fakeEngine(new Map([[2, cause]]));
    const result = await ocrPdf(await scannedPdf(3), { assets, createCanvas, workers: 1, resume: false });

    expect(result.failures).toEqual([{ index: 1, error: cause }]);
    expect(result.pages.map((p) => [p.text, p.ocr, p.failed])).toEqual([
      ['Page1', true, false],
      ['', false, true],
      ['Page3', true, false],
    ]);
    expect(result.keptPages).toBe(0);
    expect(await pageTexts(result.pdf)).toEqual(['Page1', '', 'Page3']);
    // The worker that failed is stopped and replaced before the next page.
    expect(engine.stopWorker).toHaveBeenCalledWith({ id: 1 });
    expect(engine.startWorkers).toHaveBeenCalledTimes(2);
    expect(engine.recognize.mock.calls.map(([worker]) => (worker as { id: number }).id)).toEqual([1, 1, 2]);
  });

  it('fails the job, with the first error, when no page could be read', async () => {
    const first = new Error('first');
    fakeEngine(
      new Map([
        [1, first],
        [2, new Error('second')],
      ]),
    );
    await expect(
      ocrPdf(await scannedPdf(2), { assets, createCanvas, workers: 2, resume: false }),
    ).rejects.toBe(first);
  });
});
