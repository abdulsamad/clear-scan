import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';

import type { OcrProgress, OcrResult } from '@clearscan/core';
import { assets, createCanvas } from './assets';
import { formatDuration, formatSize, plural } from './format';
import { initLanguagePicker, selectedLanguages } from './languages';
import { countJob, initUsageNote } from './usage';

interface Job {
  file: File;
  el: HTMLElement;
  controller: AbortController;
  status: HTMLElement;
  detail: HTMLElement;
  bar: HTMLProgressElement;
  actions: HTMLElement;
  cancelButton: HTMLButtonElement;
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}

const jobsList = byId<HTMLUListElement>('jobs');
const jobTemplate = byId<HTMLTemplateElement>('job-tpl');
const hiddenWarning = byId('hidden-warn');
const fileInput = byId<HTMLInputElement>('file');
const dropZone = byId('drop');
const forceOcr = byId<HTMLInputElement>('force-ocr');

// Remember the "re-read pages with text" choice per browser.
try {
  forceOcr.checked = localStorage.getItem('ocr-force') === '1';
} catch {
  // storage unavailable: default off
}
forceOcr.addEventListener('change', () => {
  try {
    localStorage.setItem('ocr-force', forceOcr.checked ? '1' : '0');
  } catch {
    // not persisted; still applies to this visit
  }
});

const queue: Job[] = [];
let running = false;
let wakeLock: WakeLockSentinel | null = null;

// --- Input -------------------------------------------------------------------

fileInput.addEventListener('change', () => {
  if (fileInput.files) addFiles(fileInput.files);
  fileInput.value = '';
});

for (const type of ['dragenter', 'dragover'] as const) {
  dropZone.addEventListener(type, (event) => {
    event.preventDefault();
    dropZone.classList.add('over');
  });
}
for (const type of ['dragleave', 'drop'] as const) {
  dropZone.addEventListener(type, () => dropZone.classList.remove('over'));
}
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  if (event.dataTransfer) addFiles(event.dataTransfer.files);
});
dropZone.addEventListener('animationend', (event) => {
  if (event.target === dropZone) dropZone.classList.remove('absorb');
});
// Dropping outside the box must not navigate away and lose running work.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

function addFiles(files: FileList): void {
  if (!files.length) return;
  absorb();
  for (const [index, file] of [...files].entries()) {
    const job = createJob(file, index);
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setState(job, 'error', 'Not a PDF file.');
      continue;
    }
    queue.push(job);
  }
  void runQueue();
}

/** Play the drop zone's "took the files" press (restarting it if one is still playing). */
function absorb(): void {
  dropZone.classList.remove('absorb');
  void dropZone.offsetWidth; // restart the animation
  dropZone.classList.add('absorb');
}

// --- Jobs --------------------------------------------------------------------

/** Cards from one drop cascade in; past this many the rest arrive together. */
const MAX_STAGGER = 6;

function createJob(file: File, batchIndex: number): Job {
  const el = jobTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
  el.style.setProperty('--i', String(Math.min(batchIndex, MAX_STAGGER)));
  const q = <T extends Element>(selector: string) => el.querySelector(selector) as T;
  const name = q<HTMLElement>('.job-name');
  name.textContent = file.name;
  name.title = file.name;
  q<HTMLElement>('.job-meta').textContent = formatSize(file.size);

  const job: Job = {
    file,
    el,
    controller: new AbortController(),
    status: q('.job-status'),
    detail: q('.job-detail'),
    bar: q('progress'),
    actions: q('.actions'),
    cancelButton: q('.cancel'),
  };
  job.bar.setAttribute('aria-label', `Progress for ${file.name}`);
  job.bar.value = 0;
  job.cancelButton.addEventListener('click', () => {
    job.controller.abort();
    const queued = queue.indexOf(job);
    if (queued >= 0) {
      queue.splice(queued, 1);
      reshape(job, () => setState(job, 'cancelled', 'Cancelled'));
    }
  });
  jobsList.append(el);
  return job;
}

/** Element-scoped view transitions (Chromium 147+); not in TypeScript's DOM types yet. */
type ScopedTransitions = { startViewTransition(update: () => void): ViewTransition };
const scopedTransitions = 'startViewTransition' in Element.prototype;

/**
 * Apply a change that reshapes a card (it finished, failed or was cancelled). Where supported, the
 * card's parts glide to their new places; elsewhere the change is simply applied. Scoped to the card,
 * so the rest of the page stays interactive and other cards can transition at the same time.
 */
function reshape(job: Job, update: () => void): void {
  if (!scopedTransitions) return update();
  const transition = (job.el as unknown as ScopedTransitions).startViewTransition(update);
  transition.ready.catch(() => {}); // skipped (e.g. a newer change on the same card): nothing to do
}

function setState(job: Job, state: 'done' | 'error' | 'cancelled', text: string): void {
  job.el.classList.remove('done', 'error', 'cancelled');
  job.el.classList.add(state);
  job.status.textContent = text;
  job.cancelButton.remove();
}

/** fraction 0-1, or null for "working, amount unknown" (indeterminate). */
function setProgress(job: Job, fraction: number | null): void {
  if (fraction === null) job.bar.removeAttribute('value');
  else job.bar.value = fraction;
}

async function runQueue(): Promise<void> {
  if (running) return;
  running = true;
  hiddenWarning.hidden = true;
  await keepAwake(true);
  try {
    for (let job = queue.shift(); job; job = queue.shift()) await runJob(job);
  } finally {
    running = false;
    await keepAwake(false);
  }
}

/** A download shorter than this (ms) is shown as "Getting ready" rather than as a download. */
const DOWNLOAD_NOTICE_AFTER = 400;

async function runJob(job: Job): Promise<void> {
  const startedAt = performance.now();
  const languages = selectedLanguages();
  let firstPageAt = 0;
  let pageCount = 0; // known once the PDF is open; reported (rounded) to the usage counter
  // From the browser's caches (or a finished preload) the download step takes a moment; it is only
  // shown as a download once it has lasted DOWNLOAD_NOTICE_AFTER, so returning visitors never see it
  // flash by. A timer reveals it even if no bytes arrive in the meantime (a stalled connection).
  let download: { done: number; total: number } | null = null;
  let downloadShown = false;
  let downloadTimer: ReturnType<typeof setTimeout> | undefined;
  const showDownload = () => {
    if (!download?.total) return;
    downloadShown = true;
    const percent = Math.min(99, Math.floor((download.done / download.total) * 100));
    job.status.textContent = `Downloading OCR engine - ${percent}%`;
    showDetail(job, 'One-time download. Next time it starts right away.');
    setProgress(job, download.done / download.total);
  };
  const onProgress = (progress: OcrProgress) => {
    const { stage, done, total } = progress;
    if (stage !== 'downloading') clearTimeout(downloadTimer);
    if (stage === 'starting-engine' || stage === 'recognizing') pageCount = total;
    switch (stage) {
      case 'downloading':
        download = { done, total };
        if (downloadShown) showDownload();
        else downloadTimer ??= setTimeout(showDownload, DOWNLOAD_NOTICE_AFTER);
        return;
      case 'recognizing': {
        const restored = progress.restored ?? 0;
        const fresh = done - restored; // pages processed in this run (the ETA ignores restored ones)
        if (fresh === 1) firstPageAt = performance.now();
        let eta = '';
        if (fresh >= 3) {
          const perPage = (performance.now() - firstPageAt) / (fresh - 1);
          eta = ` - about ${formatDuration(perPage * (total - done))} left`;
        }
        job.status.textContent =
          fresh === 0 && restored
            ? `Resuming - ${plural(restored, 'page')} of ${total.toLocaleString()} already done`
            : `Page ${done.toLocaleString()} of ${total.toLocaleString()}${eta}`;
        showDetail(job, 'Progress is saved: if this tab closes, drop the same file again to continue.');
        setProgress(job, total ? done / total : null);
        return;
      }
      case 'assembling':
        job.status.textContent = `Building searchable PDF - page ${done.toLocaleString()} of ${total.toLocaleString()}`;
        setProgress(job, total ? done / total : null);
        return;
      case 'opening':
        job.status.textContent = 'Opening PDF';
        showDetail(job, '');
        break;
      case 'starting-engine':
        job.status.textContent = `Starting OCR engine - ${plural(total, 'page')}`;
        break;
      case 'saving':
        job.status.textContent = 'Saving PDF';
        break;
    }
    setProgress(job, null);
  };

  try {
    job.status.textContent = 'Getting ready';
    setProgress(job, null);
    // The OCR pipeline (pdf.js, pdf-lib, Tesseract.js) is ~900 KB; loaded on first use or by preload().
    const { ocrPdf, forgetJob } = await import('@clearscan/core');
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    const result = await ocrPdf(bytes, {
      assets,
      createCanvas,
      onProgress,
      signal: job.controller.signal,
      languages,
      forceOcr: forceOcr.checked,
    });
    const elapsed = performance.now() - startedAt;
    reshape(job, () => finish(job, result, elapsed, forgetJob));
    countJob('done', job.file.size, result.pages.length, languages.length);
  } catch (error) {
    const cancelled = error instanceof DOMException && error.name === 'AbortError';
    countJob(cancelled ? 'cancelled' : 'failed', job.file.size, pageCount, languages.length);
    if (cancelled) {
      reshape(job, () => setState(job, 'cancelled', 'Cancelled'));
    } else {
      console.error(error);
      const message = error instanceof Error && error.message ? error.message : '';
      reshape(job, () =>
        setState(job, 'error', message || 'Something went wrong while processing this file.'),
      );
    }
  }
}

function finish(
  job: Job,
  result: OcrResult,
  elapsedMs: number,
  forgetJob: (key: string) => Promise<void>,
): void {
  const stem = job.file.name.replace(/\.pdf$/i, '');
  const pages = result.pages.length;
  const ocrPages = pages - result.keptPages;
  let note = `Done - ${plural(pages, 'page')} in ${formatDuration(elapsedMs)}`;
  if (ocrPages && result.emptyPages === ocrPages)
    note += '. No text was found on any page - check the PDF is a scan of text.';
  else if (result.emptyPages) note += ` (${plural(result.emptyPages, 'blank page')})`;
  setState(job, 'done', note);
  showQuality(job, result);

  const pdfLink = downloadLink(
    new Blob([result.pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
    `${stem}-ocr.pdf`,
    'Searchable PDF',
  );
  pdfLink.classList.add('primary');
  // Once the user has the file, the saved per-page results are no longer needed.
  const { jobKey } = result;
  if (jobKey) pdfLink.addEventListener('click', () => void forgetJob(jobKey), { once: true });
  const textLink = downloadLink(
    new Blob([result.text], { type: 'text/plain;charset=utf-8' }),
    `${stem}-ocr.txt`,
    'Text file',
  );
  job.actions.append(pdfLink, textLink);
}

/** Pages below this mean word confidence are worth a manual check. */
const LOW_CONFIDENCE = 60;

function showQuality(job: Job, result: OcrResult): void {
  const read = result.pages
    .map((page, i) => ({ ...page, number: i + 1 }))
    .filter((p) => p.ocr && p.confidence !== null && p.text.trim());
  const parts: string[] = [];
  if (result.restoredPages)
    parts.push(`${plural(result.restoredPages, 'page')} restored from an earlier run`);
  if (result.keptPages) parts.push(`${plural(result.keptPages, 'page')} already had real text, kept as is`);
  if (read.length) {
    const average = read.reduce((sum, p) => sum + (p.confidence ?? 0), 0) / read.length;
    parts.push(`average confidence ${Math.round(average)}%`);
    const low = read.filter((p) => (p.confidence ?? 0) < LOW_CONFIDENCE).map((p) => p.number);
    if (low.length) {
      const shown = low.slice(0, 5).join(', ');
      const more = low.length > 5 ? ` and ${low.length - 5} more` : '';
      parts.push(`worth checking: page${low.length === 1 ? '' : 's'} ${shown}${more} (low confidence)`);
    }
  }
  const text = parts.join(' - ');
  showDetail(job, text && text.charAt(0).toUpperCase() + text.slice(1));
}

function showDetail(job: Job, text: string): void {
  job.detail.textContent = text;
  job.detail.hidden = !text;
}

function downloadLink(blob: Blob, filename: string, label: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = 'btn';
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.append(downloadIcon(), label);
  a.setAttribute('aria-label', `Download ${label.toLowerCase()}: ${filename}`);
  return a;
}

function downloadIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({
    width: '15',
    height: '15',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2.2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })) {
    svg.setAttribute(k, v);
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 4v12M7 11l5 5 5-5M5 20h14');
  svg.append(path);
  return svg;
}

// --- Keep the machine awake and the tab open while working -------------------

async function keepAwake(on: boolean): Promise<void> {
  try {
    if (on && !wakeLock && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // Not supported or denied: processing still works.
  }
}

document.addEventListener('visibilitychange', () => {
  if (!running) return;
  if (document.visibilityState === 'hidden') {
    // Hidden tabs are throttled hard; say so when the user comes back.
    hiddenWarning.hidden = false;
  } else {
    // The browser drops the lock when the tab is hidden; take it back.
    wakeLock = null;
    void keepAwake(true);
  }
});

window.addEventListener('beforeunload', (event) => {
  if (running) event.preventDefault();
});

initLanguagePicker(preload);
initUsageNote();

// --- Preload the engine while the visitor reads the page --------------------------------------
// About 4 MB the first time (engine + default language), then cached. Loading it while idle means
// the first PDF usually starts at once; a job that starts mid-preload joins the same downloads.
// Skipped when the visitor asked to save data or is on a very slow connection: the job still
// downloads everything it needs, with progress on its card.

interface NetworkInformation {
  saveData?: boolean;
  effectiveType?: string;
}

function preload(): void {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? '')) return;
  void import('@clearscan/core')
    .then(({ prepareEngine }) => prepareEngine(assets, selectedLanguages()))
    .catch(() => {
      // Offline or a network hiccup: the job will try again and report a real failure.
    });
}

function whenIdle(run: () => void): void {
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}
if (document.readyState === 'complete') whenIdle(preload);
else window.addEventListener('load', () => whenIdle(preload), { once: true });

// Before M3, Tesseract.js cached language models in its own IndexedDB database ("keyval-store",
// from idb-keyval). Models now live in the Cache API, checked against known hashes, so that copy
// (tens of MB per language) is dead weight on returning visitors' disks. Delete it if present.
async function dropLegacyModelCache(): Promise<void> {
  try {
    const databases = await indexedDB.databases();
    if (databases.some((db) => db.name === 'keyval-store')) indexedDB.deleteDatabase('keyval-store');
  } catch {
    // IndexedDB unavailable (e.g. some private modes): nothing was cached there either.
  }
}
void dropLegacyModelCache();
