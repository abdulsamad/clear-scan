import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recognize, stopWorker, type TesseractWorker } from '../src/engine/tesseract';
import { OcrError, openForEditing } from '../src/open';
import type { OcrAssets } from '../src/pipeline';
import { prepareEngine } from '../src/prepare';

/** What openForEditing throws for these bytes. */
async function openError(bytes: Uint8Array): Promise<OcrError> {
  const error = await openForEditing(bytes).then(
    () => null,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(OcrError);
  return error as OcrError;
}

describe('errors written for people', () => {
  it('a damaged or fake PDF is described in plain words; the parser message goes in `cause`', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const pdf = await doc.save({ useObjectStreams: false });
    const truncated = pdf.slice(0, Math.floor(pdf.length * 0.4)); // like QA file f03 (cut at 70%)
    for (const bytes of [
      truncated,
      new Uint8Array(), // f07: zero bytes
      new TextEncoder().encode('<!doctype html><title>Not a PDF</title>'), // f08: HTML named .pdf
    ]) {
      const error = await openError(bytes);
      expect(error.code).toBe('unreadable');
      expect(error.message).toMatch(/^This PDF can't be read/);
      expect(error.message).not.toMatch(/parse|offset|line:|header/i);
      expect(error.cause).toBeInstanceOf(Error);
    }
  });

  it("an encrypted PDF it can't open keeps its message", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    // An /Encrypt dictionary without the /O and /U every standard one has.
    doc.context.trailerInfo.Encrypt = doc.context.register(
      doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 }),
    );
    const error = await openError(await doc.save({ useObjectStreams: false }));
    expect(error.code).toBe('encrypted');
    expect(error.message).toBe(
      "This PDF is encrypted in a way that can't be opened here. Remove the protection and try again.",
    );
  });

  describe('a failed engine download', () => {
    afterEach(() => vi.unstubAllGlobals());
    const assets: OcrAssets = {
      tesseract: { workerUrl: 'https://site.test/w.js', coreUrl: 'https://site.test/core.js' },
      pdfjsWorkerUrl: 'https://site.test/pdf.worker.mjs',
      pdfjsDataUrl: 'https://site.test/pdfjs/',
      modelsUrl: 'https://site.test/models/',
    };

    it('says to check the connection, whatever the network error said', async () => {
      const offline = new TypeError('Failed to fetch');
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(offline)),
      );
      const error = await prepareEngine(assets, ['eng']).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(OcrError);
      expect((error as OcrError).code).toBe('engine');
      expect((error as OcrError).message).toMatch(/Check your internet connection/);
      expect((error as OcrError).cause).toBe(offline);
    });
  });
});

/** A stand-in for a tesseract.js worker that records the jobs sent to it. */
function fakeWorker() {
  const jobs: string[] = [];
  let terminated = false;
  const job = (name: string, result: unknown) => () => {
    // tesseract.js 7 sends to a terminated worker through a null reference: an unhandled rejection.
    if (terminated) throw new Error(`${name} sent to a terminated worker`);
    jobs.push(name);
    return Promise.resolve(result);
  };
  const worker = {
    setParameters: job('setParameters', {}),
    recognize: job('recognize', { data: { text: 'hi', pdf: [37, 80, 68, 70], confidence: 90 } }),
    terminate: () => {
      terminated = true;
      return Promise.resolve();
    },
  } as unknown as TesseractWorker;
  return { worker, jobs };
}

const image = new ArrayBuffer(8); // a page image (PPM bytes, as renderPage gives them)

describe('recognize', () => {
  it('reads a page', async () => {
    const { worker, jobs } = fakeWorker();
    const result = await recognize(worker, image, 300);
    expect(result.text).toBe('hi');
    expect(jobs).toEqual(['setParameters', 'recognize']);
  });

  it('sends nothing to a worker that was stopped while its page was rendered', async () => {
    const { worker, jobs } = fakeWorker();
    await stopWorker(worker); // e.g. another page failed and the job stopped every worker
    await expect(recognize(worker, image, 300)).rejects.toThrow('stopped');
    expect(jobs).toEqual([]);
  });

  it('sends nothing more to a worker stopped while it took the settings', async () => {
    const { worker, jobs } = fakeWorker();
    const setParameters = worker.setParameters.bind(worker);
    worker.setParameters = (async (...args: Parameters<typeof setParameters>) => {
      const result = await setParameters(...args);
      await stopWorker(worker); // stopped (job cancelled) just as the settings were confirmed
      return result;
    }) as typeof worker.setParameters;
    await expect(recognize(worker, image, 300)).rejects.toThrow('stopped');
    expect(jobs).toEqual(['setParameters']);
  });
});
