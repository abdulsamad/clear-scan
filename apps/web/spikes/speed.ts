// Spike: what limits reading speed on a computer with many cores? Each Tesseract worker can have a
// core of its own, while looking at, drawing and cleaning pages share the main thread and pdf.js's one
// worker. Run by hand, in a real browser on a real computer: open /spikes/speed.html on the dev server.
//
// Each worker count is timed with the steps the app takes for a scanned page. The app's worker count
// and the highest one are also timed with cleaning done beforehand, then with everything but OCR done
// beforehand. Those show the most that making that work free could gain. The real gain is smaller:
// the work still needs a core, and part of drawing (decoding images) is off the main thread already.

import { PDFDocument } from 'pdf-lib';
import { assets, createCanvas } from '../src/assets';
import { analysePage, hasRealText } from '../../../packages/core/src/classify';
import { cleanForReading } from '../../../packages/core/src/clean';
import {
  defaultWorkerCount,
  recognize,
  stopWorker,
  type TesseractWorker,
} from '../../../packages/core/src/engine/tesseract';
import { openForEditing, openForRendering } from '../../../packages/core/src/open';
import { readingDpi, renderedPixels, renderPage, yieldToMain } from '../../../packages/core/src/render';
import { extractPages } from '../../../packages/core/src/sample';
import { engine } from './shared';

/** Different pages taken from the file. Their cleaned images stay in memory (~25 MB each). */
const MAX_PAGES = 6;
/** Pages read per worker in each timing, at least. The first is not counted. */
const PAGES_PER_WORKER = 5;
/** Above the app's cap of 8, to see whether raising it would help. */
const MAX_WORKERS = 16;

type Mode = 'normal' | 'cleanup free' | 'OCR only';
const MODES: Mode[] = ['normal', 'cleanup free', 'OCR only'];

/** Milliseconds a page spent in each step, waiting for its turn included. */
interface Steps {
  look: number;
  draw: number;
  clean: number;
  ocr: number;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = byId('status');
const out = byId('out');
const startButton = byId<HTMLButtonElement>('start');
const copyButton = byId<HTMLButtonElement>('copy');

const log = (line: string) => {
  out.textContent += `${line}\n`;
};
const seconds = (ms: number) => (ms / 1000).toFixed(2);
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);

async function timed<T>(steps: Steps, step: keyof Steps, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await work();
  steps[step] = performance.now() - started;
  return result;
}

const noSteps = (): Steps => ({ look: 0, draw: 0, clean: 0, ocr: 0 });

/** Up to `MAX_PAGES` page indices spread evenly through the file. */
function spreadPages(count: number): number[] {
  const wanted = Math.min(count, MAX_PAGES);
  return Array.from({ length: wanted }, (_, i) => Math.floor(((i + 0.5) * count) / wanted));
}

async function inputBytes(): Promise<Uint8Array> {
  const file = byId<HTMLInputElement>('file').files?.[0];
  if (file) return new Uint8Array(await file.arrayBuffer());
  const response = await fetch('/sample-book-1827.pdf');
  if (!response.ok) throw new Error(`Could not load the sample: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The chosen pages over and over, at least `atLeast` in all, each copy with images of its own. pdf.js
 * does the work once when one page is drawn twice at the same time, which would make many workers
 * look faster than they are in a real file, where every page is drawn once.
 */
async function repeatedPages(source: PDFDocument, indices: number[], atLeast: number): Promise<PDFDocument> {
  const chosen = await openForEditing(await extractPages(source, source.getPages(), indices));
  const repeated = await PDFDocument.create({ updateMetadata: false });
  while (repeated.getPageCount() < atLeast)
    // Each call copies the pages' images again.
    for (const page of await repeated.copyPages(chosen, chosen.getPageIndices())) repeated.addPage(page);
  return repeated;
}

async function clean(image: ArrayBuffer, dpi: number) {
  const pixels = renderedPixels(image);
  if (pixels) await cleanForReading(pixels, dpi, yieldToMain);
}

async function run() {
  const cores = navigator.hardwareConcurrency;
  const appCount = defaultWorkerCount();
  const highest = Math.max(appCount, Math.min(cores, MAX_WORKERS));
  const source = await openForEditing(await inputBytes());
  const indices = spreadPages(source.getPageCount());
  // Twice the workers, so a page's copy is long finished when its turn comes again.
  const repeated = await repeatedPages(source, indices, 2 * highest);
  const task = openForRendering(await repeated.save(), assets, repeated, createCanvas);
  let workers: TesseractWorker[] = [];
  let wasHidden = document.hidden;
  const onVisibility = () => {
    wasHidden ||= document.hidden;
  };
  document.addEventListener('visibilitychange', onVisibility);
  try {
    const doc = await task.promise;
    log(navigator.userAgent);
    log(`cores ${cores}, app uses ${appCount} workers`);
    log(`file has ${source.getPageCount()} pages, ${indices.length} of them used`);

    /** The app's steps before OCR (pipeline.ts, `read`), for page `number` (from 1) of the test file. */
    const prepare = async (number: number, steps: Steps, cleaning: boolean) => {
      const content = await timed(steps, 'look', async () => analysePage(await doc.getPage(number)));
      const { image, dpi } = await timed(steps, 'draw', () =>
        renderPage(doc, number, createCanvas, readingDpi(content.scanDpi)),
      );
      if (cleaning) await timed(steps, 'clean', () => clean(image, dpi));
      return { image, dpi, content };
    };

    // One page at a time, nothing else running: what each step costs by itself.
    status.textContent = 'Drawing and cleaning a few pages...';
    // Untimed: the first page also loads decoders. A copy the timings below do not start with.
    await prepare(doc.numPages, noSteps(), true);
    const alone: Steps[] = [];
    const ready: { image: ArrayBuffer; dpi: number }[] = [];
    let keptByApp = 0;
    for (let i = 0; i < indices.length; i++) {
      const steps = noSteps();
      const { image, dpi, content } = await prepare(i + 1, steps, true);
      if (hasRealText(content)) keptByApp++;
      alone.push(steps);
      ready.push({ image, dpi });
    }
    const readyAt = (i: number) => ready[i % ready.length] as (typeof ready)[number];
    if (keptByApp)
      log(
        `${keptByApp} of the pages used already have real text: the app would not read them, this test does`,
      );

    status.textContent = `Starting ${highest} OCR workers...`;
    workers = await engine(highest);
    // Untimed: a worker's first page is slower.
    await Promise.all(workers.map((worker, i) => recognize(worker, readyAt(i).image, readyAt(i).dpi)));
    const [first] = workers;
    if (!first) throw new Error('no worker');
    for (const [i, steps] of alone.entries())
      await timed(steps, 'ocr', () => recognize(first, readyAt(i).image, readyAt(i).dpi));
    const cells = (steps: Steps[]) =>
      (['look', 'draw', 'clean', 'ocr'] as const)
        .map((step) => seconds(mean(steps.map((s) => s[step]))).padEnd(7))
        .join('');
    log('\nseconds per step, one page at a time:');
    log('look   draw   clean  OCR');
    log(cells(alone));
    log('\nseconds per step, waiting included:');
    log('workers  mode           s/page  in OCR  look   draw   clean  OCR');

    const measure = async (count: number, mode: Mode) => {
      status.textContent = `Timing ${count} worker${count === 1 ? '' : 's'}, ${mode}...`;
      // Whole rounds of the pages, so that every page is read equally often.
      const rounds = Math.max(2, Math.ceil((count * PAGES_PER_WORKER) / ready.length));
      const total = rounds * ready.length;
      const cycles: { page: number; started: number; ms: number; steps: Steps }[] = [];
      let next = 0;
      let ranOut = Infinity;
      await Promise.all(
        workers.slice(0, count).map(async (worker) => {
          let isFirst = true;
          while (next < total) {
            const i = next++;
            const steps = noSteps();
            const started = performance.now();
            let { image, dpi } = readyAt(i);
            if (mode !== 'OCR only') {
              const drawn = await prepare((i % doc.numPages) + 1, steps, mode === 'normal');
              // Uncleaned, the page cleaned beforehand is read instead, so OCR does the same work.
              if (mode === 'normal') ({ image, dpi } = drawn);
            }
            await timed(steps, 'ocr', () => recognize(worker, image, dpi));
            // Not a worker's first page: at the start all of them wait to draw at once.
            if (!isFirst)
              cycles.push({ page: i % ready.length, started, ms: performance.now() - started, steps });
            isFirst = false;
          }
          ranOut = Math.min(ranOut, performance.now());
        }),
      );
      // Nor pages begun after the first worker ran out of work: a long file has no such end.
      const steady = cycles.filter((cycle) => cycle.started < ranOut);
      // The mean of each page's own mean, so the pages left out do not change the mix.
      const byPage = ready
        .map((_, page) => steady.filter((cycle) => cycle.page === page).map((cycle) => cycle.ms))
        .filter((times) => times.length);
      const perPage = mean(byPage.map(mean)) / count;
      // Includes copying the image to the worker and waiting for the main thread to take its answer.
      const inOcr = mean(steady.map((cycle) => cycle.steps.ocr / cycle.ms));
      log(
        `${String(count).padEnd(9)}${mode.padEnd(15)}${seconds(perPage).padEnd(8)}` +
          `${`${Math.round(inOcr * 100)}%`.padEnd(8)}${cells(steady.map((cycle) => cycle.steps))}`,
      );
    };

    const compared = [...new Set([appCount, highest])];
    for (const count of [1, 2, 4, 6, 12])
      if (count < highest && !compared.includes(count)) await measure(count, 'normal');
    // There and back, so that a computer slowing down as it heats up shows, and hits every mode alike.
    const runs = compared.flatMap((count) => MODES.map((mode) => [count, mode] as const));
    for (const [count, mode] of [...runs, ...runs.toReversed()]) await measure(count, mode);
    if (wasHidden) log('\nThe tab was hidden during the test, which slows it down: please run it again.');
    status.textContent = 'Done. Press "Copy results".';
  } finally {
    document.removeEventListener('visibilitychange', onVisibility);
    await Promise.allSettled(workers.map(stopWorker));
    await task.destroy();
  }
}

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  copyButton.disabled = true;
  out.textContent = '';
  try {
    await run();
  } catch (error) {
    console.error(error);
    status.textContent = 'It failed. Press "Copy results" and send them anyway.';
    log(`\nFailed: ${String(error)}`);
  } finally {
    startButton.disabled = false;
    copyButton.disabled = false;
  }
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(out.textContent ?? '');
    status.textContent = 'Copied.';
  } catch {
    status.textContent = 'The browser did not allow copying: select the text below and copy it by hand.';
  }
});
