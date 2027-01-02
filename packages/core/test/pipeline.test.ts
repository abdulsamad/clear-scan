// ocrPdf end to end in Node: real pdf.js (legacy build), classification and assembly; the engine
// download, rendering and Tesseract are stand-ins, so a page's recognition can be made to fail.
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Recognition, TesseractWorker } from '../src/engine/tesseract';
import { ocrPdf, type OcrAssets } from '../src/pipeline';
import { removePassword } from '../src/unprotect';

const engine = vi.hoisted(() => ({
  recognize: vi.fn(),
  startWorkers: vi.fn(),
  stopWorker: vi.fn(),
  hasFailed: vi.fn((_worker: unknown) => false),
}));
const cleaning = vi.hoisted(() => ({ cleanForReading: vi.fn(async () => ({ specks: 0, bitonal: false })) }));
/** What the visitor does at the browser's next turn, if anything, and whether the clean-up ran. */
const turn = vi.hoisted(() => ({ click: undefined as (() => void) | undefined }));
const compacting = vi.hoisted(() => ({ cleaned: vi.fn() }));

vi.mock('../src/engine/tesseract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/engine/tesseract')>()),
  ...engine,
}));
vi.mock('../src/prepare', () => ({ prepareEngine: async () => [] }));
vi.mock('../src/compact', async (importOriginal) => {
  const compact = await importOriginal<typeof import('../src/compact')>();
  return {
    ...compact,
    removeUnreachableObjects: (...args: Parameters<typeof compact.removeUnreachableObjects>) => {
      compacting.cleaned();
      return compact.removeUnreachableObjects(...args);
    },
  };
});
vi.mock('../src/render', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/render')>()),
  yieldToMain: async () => {
    await new Promise((resolve) => setImmediate(resolve));
    turn.click?.();
  },
  // The page number stands in for the image, so recognize knows which page it reads, and at what dpi.
  renderPage: async (_doc: unknown, pageNumber: number, _canvas: unknown, dpi: number) => ({
    image: pageNumber,
    dpi,
  }),
  // Its pixels, for cleaning (a stand-in too: cleaning has tests of its own).
  renderedPixels: (pageNumber: number) => ({
    width: 1,
    height: 1,
    channels: 3,
    data: new Uint8Array(3),
    pageNumber,
  }),
}));
vi.mock('../src/clean', () => cleaning);
vi.mock('../src/open', async (importOriginal) => {
  const { encryptionOf } = await import('../src/encryption');
  return {
    ...(await importOriginal<typeof import('../src/open')>()),
    // With the password of a file that needs one, as the real one opens it (ADR 53).
    openForRendering: (bytes: Uint8Array, _assets: unknown, editable: PDFDocument) =>
      getDocument({ data: bytes, verbosity: 0, password: encryptionOf(editable)?.password }),
  };
});
// Whether a job's pages are saved for resume: the store is opened for it.
const stores = vi.hoisted(() => ({ opened: vi.fn() }));
vi.mock('../src/store', async (importOriginal) => {
  const store = await importOriginal<typeof import('../src/store')>();
  return {
    ...store,
    openPageStore: (...args: Parameters<typeof store.openPageStore>) => {
      stores.opened(...args);
      return store.openPageStore(...args);
    },
  };
});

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

async function pageTexts(bytes: Uint8Array, password?: string): Promise<string[]> {
  const task = getDocument({ data: bytes.slice(), verbosity: 0, password });
  const doc = await task.promise;
  const texts = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  await task.destroy();
  return texts;
}

/**
 * Workers are plain objects; `recognize` reads page n as `read(n)` ("Page<n>" by default), except the
 * pages in `failing`.
 */
function fakeEngine(failing: Map<number, Error>, read = (page: number) => `Page${page}`) {
  let made = 0;
  engine.startWorkers.mockImplementation(async (count: number) =>
    Array.from({ length: count }, () => ({ id: ++made }) as unknown as TesseractWorker),
  );
  engine.stopWorker.mockResolvedValue(undefined);
  engine.recognize.mockImplementation(
    async (_worker: TesseractWorker, page: number): Promise<Recognition> => {
      const error = failing.get(page);
      if (error) throw error;
      const text = read(page);
      return {
        text,
        layerPdf: await layerPdf(text),
        confidence: 90,
        skew: 0,
        rotation: 0,
        unreadInk: false,
        doubtful: [],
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

  it('replaces a worker that failed on the way to a page it did read (ADR 65)', async () => {
    fakeEngine(new Map());
    engine.hasFailed.mockImplementation((worker) => (worker as { id: number }).id === 1);
    const result = await ocrPdf(await scannedPdf(3), { assets, createCanvas, workers: 1, resume: false });
    engine.hasFailed.mockImplementation(() => false);
    expect(result.failures).toEqual([]);
    expect(await pageTexts(result.pdf)).toEqual(['Page1', 'Page2', 'Page3']);
    expect(engine.recognize.mock.calls.map(([worker]) => (worker as { id: number }).id)).toEqual([1, 2, 2]);
  });
});

describe('ocrPdf on real text over a full-page image (ADR 29)', () => {
  afterEach(() => vi.clearAllMocks());

  const REPORT = 'Quarterly report for the board, prepared by the finance team in March.';
  /** A 1 x 1 white PNG. */
  const PNG = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'),
    (c) => c.charCodeAt(0),
  );

  /** One page: an image covering all of it (a background), and REPORT drawn over it as real text. */
  async function backgroundPdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.drawImage(await doc.embedPng(PNG), { x: 0, y: 0, width: 612, height: 792 });
    page.drawText(REPORT, { x: 40, y: 700, size: 11, font: await doc.embedFont(StandardFonts.Helvetica) });
    return doc.save();
  }

  it('keeps the page as is when OCR only read its text again', async () => {
    fakeEngine(new Map(), () => REPORT.replace('board', 'b0ard'));
    const result = await ocrPdf(await backgroundPdf(), { assets, createCanvas, workers: 1, resume: false });
    expect(engine.recognize).toHaveBeenCalledTimes(1); // read, as before: the image covers the page
    expect(result.pages.map((p) => [p.ocr, p.confidence])).toEqual([[false, null]]);
    expect(result.keptPages).toBe(1);
    // Its text once, not twice.
    expect(await pageTexts(result.pdf)).toEqual([REPORT]);
  });

  it('reads the page when its image shows text of its own', async () => {
    const table = 'Region North 1204 South 988 East 1501 West 1311 Total 5004 Margin 12 percent';
    fakeEngine(new Map(), () => `${REPORT} ${table}`);
    const result = await ocrPdf(await backgroundPdf(), { assets, createCanvas, workers: 1, resume: false });
    expect(result.pages.map((p) => p.ocr)).toEqual([true]);
  });

  it('reads the page when OCR is forced, whatever it repeats', async () => {
    fakeEngine(new Map(), () => REPORT);
    const result = await ocrPdf(await backgroundPdf(), {
      assets,
      createCanvas,
      workers: 1,
      resume: false,
      forceOcr: true,
    });
    expect(result.pages.map((p) => p.ocr)).toEqual([true]);
  });
});

describe('ocrPdf reads a scan at its own resolution (ADR 38)', () => {
  afterEach(() => vi.clearAllMocks());

  /** A one-inch page that is all scan: `width` grey pixels across it, and a 300 dpi blank page. */
  async function scanPdf(width: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const image = context.stream(new Uint8Array(width * width).fill(200), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: width,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
    });
    const page = doc.addPage([72, 72]);
    page.node.set(PDFName.of('Contents'), context.register(context.stream('q 72 0 0 72 0 0 cm /Im0 Do Q')));
    page.node.set(PDFName.of('Resources'), context.obj({ XObject: { Im0: context.register(image) } }));
    doc.addPage([72, 72]);
    return doc.save();
  }
  const readAt = () => engine.recognize.mock.calls.map(([, , dpi]) => Math.round(dpi as number));

  it.each([false, true])('with OCR forced: %s', async (forceOcr) => {
    fakeEngine(new Map());
    await ocrPdf(await scanPdf(200), { assets, createCanvas, workers: 1, resume: false, forceOcr });
    expect(readAt()).toEqual([200, 300]);
  });
});

describe('ocrPdf on a file protected only by an owner password (ADR 35)', () => {
  afterEach(() => vi.clearAllMocks());

  it('reads it and saves the result protected the same way', async () => {
    const input = new Uint8Array(readFileSync(new URL('fixtures/encrypted/aes-256.pdf', import.meta.url)));
    fakeEngine(new Map());
    const result = await ocrPdf(input, { assets, createCanvas, workers: 1, resume: false });
    expect(result.pages.map((p) => p.ocr)).toEqual([true]);
    expect(new TextDecoder('latin1').decode(result.pdf)).toContain('/Encrypt');
    // Any viewer opens it without a password: the page's own text and the new layer.
    expect((await pageTexts(result.pdf))[0]).toBe('ProtectedPage1');
  });
});

describe('ocrPdf on a file that needs a password (ADR 53)', () => {
  afterEach(() => vi.clearAllMocks());
  const input = () =>
    new Uint8Array(readFileSync(new URL('fixtures/encrypted/user-aes-128.pdf', import.meta.url)));

  it('reads it with its password and saves the result with the same password, keeping nothing', async () => {
    fakeEngine(new Map());
    // Resume is on by default, but never for a file that needs a password: its text isn't kept.
    const result = await ocrPdf(input(), { assets, createCanvas, workers: 1, password: 'user' });
    expect(result.pages.map((p) => p.ocr)).toEqual([true]);
    expect(stores.opened).not.toHaveBeenCalled();
    expect(result.jobKey).toBeNull();
    expect((await pageTexts(result.pdf, 'user'))[0]).toBe('ProtectedPage1');
    await expect(pageTexts(result.pdf)).rejects.toThrow(/password/i);
  });

  it('makes a result whose password can be removed afterwards (ADR 82)', async () => {
    fakeEngine(new Map());
    const result = await ocrPdf(input(), { assets, createCanvas, workers: 1, password: 'user' });
    const pdf = await removePassword(result.pdf, 'user');
    expect(new TextDecoder('latin1').decode(pdf)).not.toContain('/Encrypt');
    expect((await pageTexts(pdf))[0]).toBe('ProtectedPage1');
  });

  it('says it needs a password, or that the one given is wrong, before reading anything', async () => {
    fakeEngine(new Map());
    for (const [password, code] of [
      [undefined, 'password'],
      ['wrong', 'wrong-password'],
    ] as const) {
      const error = await ocrPdf(input(), { assets, createCanvas, workers: 1, password }).catch((e) => e);
      expect(error).toMatchObject({ name: 'OcrError', code });
    }
    expect(engine.recognize).not.toHaveBeenCalled();
  });

  it('saves the pages of a file anyone can open, as before', async () => {
    const owner = new Uint8Array(readFileSync(new URL('fixtures/encrypted/aes-256.pdf', import.meta.url)));
    fakeEngine(new Map());
    await ocrPdf(owner, { assets, createCanvas, workers: 1 });
    expect(stores.opened).toHaveBeenCalledOnce();
  });
});

describe('ocrPdf cleans the copy Tesseract reads (ADR 52)', () => {
  afterEach(() => vi.clearAllMocks());

  it('cleans each page it reads, at the resolution it is read at', async () => {
    fakeEngine(new Map());
    await ocrPdf(await scannedPdf(2), { assets, createCanvas, workers: 1, resume: false });
    const cleaned = cleaning.cleanForReading.mock.calls as unknown as [{ pageNumber: number }, number][];
    expect(cleaned.map(([pixels, dpi]) => [pixels.pageNumber, dpi])).toEqual(
      engine.recognize.mock.calls.map(([, page, dpi]) => [page, dpi]),
    );
  });

  it('reads a page as it is when it cannot be cleaned', async () => {
    fakeEngine(new Map());
    cleaning.cleanForReading.mockRejectedValueOnce(new RangeError('Array buffer allocation failed'));
    const result = await ocrPdf(await scannedPdf(2), { assets, createCanvas, workers: 1, resume: false });
    expect(result.failures).toEqual([]);
    expect(result.pages.map((p) => p.text)).toEqual(['Page1', 'Page2']);
    expect(engine.startWorkers).toHaveBeenCalledTimes(1); // no worker replaced
  });

  it('stops cleaning when the job is cancelled', async () => {
    fakeEngine(new Map());
    const controller = new AbortController();
    let stopped: unknown = null;
    cleaning.cleanForReading.mockImplementationOnce(async (...args: unknown[]) => {
      const pause = args[2] as () => Promise<void>;
      controller.abort();
      try {
        await pause();
      } catch (error) {
        stopped = error;
        throw error;
      }
      return { specks: 0, bitonal: false };
    });
    const job = ocrPdf(await scannedPdf(2), {
      assets,
      createCanvas,
      workers: 1,
      resume: false,
      signal: controller.signal,
    });
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(stopped).toMatchObject({ name: 'AbortError' }));
    expect(engine.recognize).not.toHaveBeenCalled();
  });

  it('gives the page a turn while it places the layers, so Cancel works there too', async () => {
    fakeEngine(new Map());
    const controller = new AbortController();
    let placed = 0;
    const job = ocrPdf(await scannedPdf(20), {
      assets,
      createCanvas,
      workers: 1,
      resume: false,
      signal: controller.signal,
      onProgress: ({ stage, done }) => {
        if (stage !== 'assembling') return;
        placed = done;
        // A click waits for the browser's next turn.
        if (done === 1) setTimeout(() => controller.abort(), 0);
        const until = performance.now() + 20; // each page is slow enough to be worth a pause
        while (performance.now() < until);
      },
    });
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    expect(placed).toBeGreaterThan(0);
    expect(placed).toBeLessThan(20);
  });

  it('sees a Cancel pressed as the last layer is placed before it cleans up the file', async () => {
    fakeEngine(new Map());
    compacting.cleaned.mockClear();
    const controller = new AbortController();
    const job = ocrPdf(await scannedPdf(2), {
      assets,
      createCanvas,
      workers: 1,
      resume: false,
      signal: controller.signal,
      onProgress: ({ stage }) => {
        if (stage === 'saving') turn.click = () => controller.abort();
      },
    });
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    turn.click = undefined;
    expect(compacting.cleaned).not.toHaveBeenCalled();
  });
});
