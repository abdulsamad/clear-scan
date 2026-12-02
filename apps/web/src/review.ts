// The review step before converting a file: page thumbnails to pick a few pages from, and the result
// of trying OCR on just those pages (page image, text read, confidence, a sample PDF to download).

import type { OcrProgress, OcrResult, PdfPreview } from '@clearscan/core';
import { downloadLink } from './download';
import { logError, SAMPLE_FAILED, userMessage } from './errors';
import { formatTilt, formatTurn, pageList, plural } from './format';
import { defaultSamplePages, MAX_SAMPLE_PAGES } from './sample';
import { type Summary, summarize } from './summary';

export interface ReviewOptions {
  preview: PdfPreview;
  /** File name without `.pdf`, for the sample download. */
  stem: string;
  /** Run OCR on a small PDF of the picked pages (the normal pipeline, without saving progress). */
  runSample(
    pdf: Uint8Array,
    onProgress: (progress: OcrProgress) => void,
    signal: AbortSignal,
  ): Promise<OcrResult>;
}

export interface Review {
  readonly element: HTMLElement;
  /** The settings changed (languages, re-reading text): a try with the old ones no longer applies. */
  invalidate(): void;
  /** Stop drawing pages and any sample run, and free the page images. */
  dispose(): void;
}

/** CSS width of a thumbnail and of a sample page image (see components.css). */
const THUMB_WIDTH = 72;
const SAMPLE_WIDTH = 120;

const pixels = (cssWidth: number) => Math.round(cssWidth * Math.min(2, globalThis.devicePixelRatio || 1));

function template(id: string): HTMLElement {
  const tpl = document.getElementById(id);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`#${id} is missing from index.html`);
  return tpl.content.firstElementChild?.cloneNode(true) as HTMLElement;
}

export function createReview({ preview, stem, runSample }: ReviewOptions): Review {
  const element = template('review-tpl');
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const strip = q<HTMLElement>('.thumbs');
  const picked = q<HTMLElement>('.picked');
  const tryButton = q<HTMLButtonElement>('.try');
  const status = q<HTMLElement>('.sample-status');
  const samples = q<HTMLOListElement>('.samples');
  const download = q<HTMLElement>('.sample-download');

  const lifetime = new AbortController();
  /** Object URLs of the thumbnails, and of the latest try (freed when the next try replaces it). */
  const thumbUrls = new Set<string>();
  const sampleUrls = new Set<string>();
  const revoke = (urls: Set<string>) => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  };
  /**
   * Draw a page into an <img>. Resolves true once drawn; false if `signal` (or closing the review)
   * cancelled it before its turn, or the page could not be drawn - the placeholder then stays.
   */
  const draw = (
    img: HTMLImageElement,
    index: number,
    cssWidth: number,
    urls: Set<string>,
    signal: AbortSignal,
  ) =>
    preview.renderPage(index, pixels(cssWidth), signal).then(
      (blob) => {
        if (lifetime.signal.aborted) return false; // drawn just as the review closed
        img.src = URL.createObjectURL(blob);
        urls.add(img.src);
        return true;
      },
      () => false,
    );

  // --- Thumbnails and picking ------------------------------------------------------------------

  const selection = new Set(defaultSamplePages(preview.pageCount));
  const boxes: HTMLInputElement[] = [];
  // Pages are drawn as they scroll into view, so even a 1,000-page file opens at once. One that
  // scrolls away before its turn is dropped from the queue (and drawn if it comes back), so the
  // pages in view never wait behind ones flicked past.
  const drawing = new Map<HTMLImageElement, AbortController>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const img = entry.target as HTMLImageElement;
        if (!entry.isIntersecting) {
          drawing.get(img)?.abort();
          continue;
        }
        if (drawing.has(img)) continue;
        const cancel = new AbortController();
        drawing.set(img, cancel);
        void draw(img, Number(img.dataset.index), THUMB_WIDTH, thumbUrls, cancel.signal).then((drawn) => {
          drawing.delete(img);
          if (drawn) observer.unobserve(img);
        });
      }
    },
    { root: strip, rootMargin: '0px 320px' },
  );
  for (let index = 0; index < preview.pageCount; index++) {
    const label = document.createElement('label');
    label.className = 'thumb';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = String(index);
    box.checked = selection.has(index);
    box.setAttribute('aria-label', `Page ${index + 1}`);
    box.tabIndex = -1; // one tab stop for the whole strip; arrow keys move between pages
    const img = document.createElement('img');
    img.alt = '';
    img.width = THUMB_WIDTH;
    img.height = Math.round(THUMB_WIDTH * 1.3);
    img.dataset.index = String(index);
    const number = document.createElement('span');
    number.className = 'thumb-number';
    number.textContent = String(index + 1);
    number.setAttribute('aria-hidden', 'true');
    label.append(box, img, number);
    strip.append(label);
    boxes.push(box);
    observer.observe(img);
  }

  // Keyboard: the strip is one tab stop (so a 1,000-page file doesn't put 1,000 stops before the
  // buttons); arrow keys, Home and End move between pages, Space ticks.
  let current = boxes[selection.size ? Math.min(...selection) : 0];
  const makeCurrent = (box: HTMLInputElement) => {
    if (current) current.tabIndex = -1;
    current = box;
    box.tabIndex = 0;
  };
  if (current) makeCurrent(current);

  let running = false;
  const sync = () => {
    const full = selection.size >= MAX_SAMPLE_PAGES;
    for (const box of boxes) box.disabled = full && !box.checked;
    // A disabled checkbox can't take focus: keep the strip's tab stop on one that can.
    if (current?.disabled) {
      const next = boxes.find((box) => box.checked);
      if (next) makeCurrent(next);
    }
    const pages = [...selection].sort((a, b) => a - b).map((i) => i + 1);
    picked.textContent = pages.length
      ? `Picked: ${pages.length === 1 ? 'page' : 'pages'} ${pageList(pages)}` +
        (full ? ` - up to ${MAX_SAMPLE_PAGES} pages at once` : ` (up to ${MAX_SAMPLE_PAGES})`)
      : `Tick up to ${MAX_SAMPLE_PAGES} pages to try.`;
    tryButton.textContent = `Try ${plural(selection.size, 'page')}`;
    tryButton.disabled = selection.size === 0;
    // While a try runs the button stays focusable (disabling it would drop keyboard focus).
    if (running) tryButton.setAttribute('aria-disabled', 'true');
    else tryButton.removeAttribute('aria-disabled');
  };
  strip.addEventListener('change', (event) => {
    const box = event.target as HTMLInputElement;
    if (box.checked) selection.add(Number(box.value));
    else selection.delete(Number(box.value));
    sync();
  });
  sync();
  strip.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLInputElement) makeCurrent(event.target);
  });
  strip.addEventListener('keydown', (event) => {
    const enabled = boxes.filter((box) => !box.disabled);
    const at = current ? enabled.indexOf(current) : -1;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    let target: HTMLInputElement | undefined;
    if (event.key === 'Home') target = enabled[0];
    else if (event.key === 'End') target = enabled.at(-1);
    else if (step) target = enabled[Math.min(enabled.length - 1, Math.max(0, at + step))];
    else return;
    event.preventDefault();
    if (target) {
      makeCurrent(target);
      target.focus();
    }
  });

  // --- Trying the picked pages -----------------------------------------------------------------

  let sampleRun: AbortController | null = null;
  const describe = (progress: OcrProgress): string => {
    const { stage, done, total } = progress;
    switch (stage) {
      case 'downloading':
        return total
          ? `Downloading OCR engine - ${Math.min(99, Math.floor((done / total) * 100))}%`
          : 'Getting ready';
      case 'recognizing':
        return `Reading page ${Math.min(done + 1, total)} of ${total}`;
      case 'assembling':
      case 'saving':
        return 'Building the sample PDF';
      default:
        return 'Starting OCR engine';
    }
  };

  const showSamples = (pages: number[], result: OcrResult, summary: Summary) => {
    revoke(sampleUrls); // the previous try's images and sample PDF
    samples.replaceChildren();
    for (const [k, index] of pages.entries()) {
      const page = result.pages[k];
      const point = summary.series[k];
      if (!page || !point) continue;
      const row = template('sample-tpl');
      const rq = <T extends Element>(selector: string) => row.querySelector(selector) as T;
      rq<HTMLElement>('.sample-page').textContent = `Page ${index + 1}`;
      const score = rq<HTMLElement>('.sample-score');
      const text = rq<HTMLElement>('.sample-text');
      text.setAttribute('aria-label', `Text read from page ${index + 1}`);
      // Labelled the same way as the summary after converting (summarize decides each page's kind).
      const tilt =
        (point.rotation ? `, read ${formatTurn(point.rotation)}` : '') +
        (point.skew ? `, ${formatTilt(point.skew)}` : '');
      score.textContent =
        point.kind === 'failed'
          ? "Couldn't be read"
          : point.kind === 'kept'
            ? 'Already had real text, kept as is'
            : point.kind === 'blank'
              ? 'No text found'
              : `${Math.round(point.confidence ?? 0)}% confidence${tilt}${point.kind === 'low' ? ' - worth checking' : ''}`;
      score.classList.toggle('low', point.kind === 'low' || point.kind === 'failed');
      text.textContent = page.text.trim() || 'No text on this page.';
      samples.append(row);
      void draw(rq<HTMLImageElement>('.sample-image'), index, SAMPLE_WIDTH, sampleUrls, lifetime.signal);
    }
    samples.hidden = false;

    const link = downloadLink(
      new Blob([result.pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
      `${stem}-sample.pdf`,
      'Sample PDF',
    );
    sampleUrls.add(link.href);
    const hint = document.createElement('span');
    hint.textContent = 'Open it in your PDF reader to try search and copy-paste.';
    download.replaceChildren(link, hint);
  };

  tryButton.addEventListener('click', async () => {
    const pages = [...selection].sort((a, b) => a - b);
    if (!pages.length || running) return;
    const run = new AbortController();
    sampleRun = run;
    running = true;
    sync();
    status.classList.remove('error');
    status.textContent = 'Getting ready';
    try {
      const pdf = await preview.extractPages(pages);
      const result = await runSample(
        pdf,
        (progress) => (status.textContent = describe(progress)),
        run.signal,
      );
      if (run.signal.aborted) return;
      const summary = summarize(result, { inputBytes: 0, elapsedMs: 0, workMs: 0, languages: [] });
      showSamples(pages, result, summary);
      const average = summary.averageConfidence;
      status.textContent =
        average === null ? 'Sample ready' : `Sample ready - average confidence ${Math.round(average)}%`;
    } catch (error) {
      if (run.signal.aborted) return;
      logError(error);
      status.classList.add('error');
      status.textContent = userMessage(error, SAMPLE_FAILED);
    } finally {
      if (sampleRun === run) {
        sampleRun = null;
        running = false;
        sync();
      }
    }
  });

  return {
    element,
    invalidate() {
      if (!sampleRun && samples.hidden) return; // nothing tried yet
      sampleRun?.abort();
      revoke(sampleUrls);
      samples.replaceChildren();
      samples.hidden = true;
      download.replaceChildren();
      status.classList.remove('error');
      status.textContent = 'Settings changed - try again to see how the pages read now.';
    },
    dispose() {
      lifetime.abort();
      sampleRun?.abort();
      for (const cancel of drawing.values()) cancel.abort();
      observer.disconnect();
      revoke(thumbUrls);
      revoke(sampleUrls);
    },
  };
}
