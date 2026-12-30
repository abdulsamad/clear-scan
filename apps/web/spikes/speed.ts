// Spike: what limits reading speed on a computer with many cores? Drawing and cleaning pages share the
// main thread, while each Tesseract worker has a core of its own. Run by hand, in a real browser on a
// real computer: open /spikes/speed.html on the dev server.
//
// Each worker count is timed with the pipeline's own steps. The app's worker count and the highest one
// are also timed with cleaning, then drawing and cleaning, done beforehand. Those show the most that
// moving that work off the main thread could gain; the real gain is smaller, as it still needs a core.

import { assets, createCanvas } from '../src/assets';
import { analysePage } from '../../../packages/core/src/classify';
import { cleanForReading } from '../../../packages/core/src/clean';
import {
  defaultWorkerCount,
  recognize,
  stopWorker,
  type TesseractWorker,
} from '../../../packages/core/src/engine/tesseract';
import { openForEditing, openForRendering } from '../../../packages/core/src/open';
import { readingDpi, renderedPixels, renderPage, yieldToMain } from '../../../packages/core/src/render';
import { engine } from './shared';

/** Different pages kept ready in memory (~25 MB each), taken in turn. */
const MAX_PAGES = 6;
/** Pages read per worker in each timing: enough that the last, uneven round matters little. */
const PAGES_PER_WORKER = 4;
/** Above the app's cap of 8, to see whether raising it would help. */
const MAX_WORKERS = 16;

type Mode = 'normal' | 'cleanup free' | 'OCR only';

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

async function timed<T>(times: number[], work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await work();
  times.push(performance.now() - started);
  return result;
}

/** Up to `MAX_PAGES` page numbers (from 1) spread evenly through the file. */
function spreadPages(count: number): number[] {
  const wanted = Math.min(count, MAX_PAGES);
  return Array.from({ length: wanted }, (_, i) => Math.floor(((i + 0.5) * count) / wanted) + 1);
}

async function inputBytes(): Promise<Uint8Array> {
  const file = byId<HTMLInputElement>('file').files?.[0];
  if (file) return new Uint8Array(await file.arrayBuffer());
  const response = await fetch('/sample-book-1827.pdf');
  if (!response.ok) throw new Error(`Could not load the sample: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function clean(image: ArrayBuffer, dpi: number) {
  const pixels = renderedPixels(image);
  if (pixels) await cleanForReading(pixels, dpi, yieldToMain);
}

async function run() {
  const bytes = await inputBytes();
  const editable = await openForEditing(bytes);
  const task = openForRendering(bytes.slice(), assets, editable, createCanvas);
  let workers: TesseractWorker[] = [];
  let wasHidden = document.hidden;
  const onVisibility = () => {
    wasHidden ||= document.hidden;
  };
  document.addEventListener('visibilitychange', onVisibility);
  try {
    const doc = await task.promise;
    const cores = navigator.hardwareConcurrency;
    const appCount = defaultWorkerCount();
    const highest = Math.max(appCount, Math.min(cores, MAX_WORKERS));
    log(navigator.userAgent);
    log(`cores ${cores}, app uses ${appCount} workers, file has ${doc.numPages} pages`);

    // One page at a time, nothing else running: what each step costs by itself.
    status.textContent = 'Drawing and cleaning a few pages...';
    const alone = { draw: [] as number[], clean: [] as number[], ocr: [] as number[] };
    const pages: { number: number; readAt: number; dpi: number; image: ArrayBuffer }[] = [];
    const numbers = spreadPages(doc.numPages);
    // Untimed: the first drawing also loads fonts and decoders.
    await renderPage(doc, numbers[0] ?? 1, createCanvas);
    for (const number of numbers) {
      const { scanDpi } = await analysePage(await doc.getPage(number));
      const readAt = readingDpi(scanDpi);
      const { image, dpi } = await timed(alone.draw, () => renderPage(doc, number, createCanvas, readAt));
      await timed(alone.clean, () => clean(image, dpi));
      pages.push({ number, readAt, dpi, image });
    }
    const pageAt = (i: number) => pages[i % pages.length] as (typeof pages)[number];

    status.textContent = `Starting ${highest} OCR workers...`;
    workers = await engine(highest);
    // Untimed: a worker's first page is slower.
    await Promise.all(workers.map((worker, i) => recognize(worker, pageAt(i).image, pageAt(i).dpi)));
    const [first] = workers;
    if (!first) throw new Error('no worker');
    for (const { image, dpi } of pages) await timed(alone.ocr, () => recognize(first, image, dpi));
    log('');
    log('One page at a time, seconds per page:');
    log(
      `  draw ${seconds(mean(alone.draw))}  clean ${seconds(mean(alone.clean))}  OCR ${seconds(mean(alone.ocr))}`,
    );
    log('');
    log('workers  mode           s/page  OCR busy  draw   clean  OCR');

    const measure = async (count: number, mode: Mode) => {
      status.textContent = `Timing ${count} worker${count === 1 ? '' : 's'}, ${mode}...`;
      const times = { draw: [] as number[], clean: [] as number[], ocr: [] as number[] };
      const total = Math.max(count * PAGES_PER_WORKER, pages.length);
      let next = 0;
      const started = performance.now();
      await Promise.all(
        workers.slice(0, count).map(async (worker) => {
          while (next < total) {
            const page = pageAt(next++);
            let { image, dpi } = page;
            if (mode !== 'OCR only') {
              const drawn = await timed(times.draw, () =>
                renderPage(doc, page.number, createCanvas, page.readAt),
              );
              // Without cleaning, the page cleaned beforehand is read, so OCR does the same work.
              if (mode === 'normal') {
                await timed(times.clean, () => clean(drawn.image, drawn.dpi));
                ({ image, dpi } = drawn);
              }
            }
            await timed(times.ocr, () => recognize(worker, image, dpi));
          }
        }),
      );
      const wall = performance.now() - started;
      // The share of the workers' time spent reading: the rest is waiting for the main thread, and
      // for the last pages of the run.
      const busy = times.ocr.reduce((sum, v) => sum + v, 0) / (wall * count);
      const cell = (values: number[]) => (values.length ? seconds(mean(values)) : '-').padEnd(7);
      log(
        `${String(count).padEnd(9)}${mode.padEnd(15)}${seconds(wall / total).padEnd(8)}` +
          `${`${Math.round(busy * 100)}%`.padEnd(10)}${cell(times.draw)}${cell(times.clean)}${cell(times.ocr)}`,
      );
    };

    const counts = [...new Set([1, 2, 4, 6, appCount, 12, highest])]
      .filter((count) => count <= highest)
      .sort((a, b) => a - b);
    for (const count of counts) await measure(count, 'normal');
    for (const count of new Set([appCount, highest])) {
      await measure(count, 'cleanup free');
      await measure(count, 'OCR only');
    }
    // The first timing again: much slower now means the computer got hot or busy, and the rest is off.
    await measure(1, 'normal');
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
  await navigator.clipboard.writeText(out.textContent ?? '');
  status.textContent = 'Copied.';
});
