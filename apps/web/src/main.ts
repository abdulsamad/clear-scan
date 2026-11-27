import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';

import type { OcrProgress, OcrResult } from '@clearscan/core';
import { assets, createCanvas } from './assets';
import { formatDuration, formatSize, plural } from './format';
import { initLanguagePicker, selectedLanguages } from './languages';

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
// Dropping outside the box must not navigate away and lose running work.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

function addFiles(files: FileList): void {
  for (const file of files) {
    const job = createJob(file);
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setState(job, 'error', 'Not a PDF file.');
      continue;
    }
    queue.push(job);
  }
  void runQueue();
}

// --- Jobs --------------------------------------------------------------------

function createJob(file: File): Job {
  const el = jobTemplate.content.firstElementChild?.cloneNode(true) as HTMLElement;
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
      setState(job, 'cancelled', 'Cancelled');
    }
  });
  jobsList.append(el);
  return job;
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

async function runJob(job: Job): Promise<void> {
  const startedAt = performance.now();
  let firstPageAt = 0;
  const onProgress = (progress: OcrProgress) => {
    const { stage, done, total } = progress;
    switch (stage) {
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
        break;
      case 'loading-languages':
        job.status.textContent = total > 1 ? `Loading languages (${done} of ${total})` : 'Loading language';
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
    // The OCR pipeline (pdf.js, pdf-lib, Tesseract.js) is ~900 KB; load it on first use.
    const { ocrPdf, forgetJob } = await import('@clearscan/core');
    const bytes = new Uint8Array(await job.file.arrayBuffer());
    const result = await ocrPdf(bytes, {
      assets,
      createCanvas,
      onProgress,
      signal: job.controller.signal,
      languages: selectedLanguages(),
      forceOcr: forceOcr.checked,
    });
    finish(job, result, performance.now() - startedAt, forgetJob);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      setState(job, 'cancelled', 'Cancelled');
    } else {
      console.error(error);
      const message = error instanceof Error && error.message ? error.message : '';
      setState(job, 'error', message || 'Something went wrong while processing this file.');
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

initLanguagePicker();
