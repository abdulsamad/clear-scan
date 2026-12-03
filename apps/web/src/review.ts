// The review step before converting a file: type the pages to try, as in a browser's print dialog,
// try OCR on just those, then compare each page as scanned with the searchable result, side by side
// (ADR 14, 36). No page is drawn until a try has finished, so a file of any length opens at once.

import type { OcrProgress, OcrResult, PageSize, PdfPreview, SampleResult } from '@clearscan/core';
import { closeAnimated } from './dialog';
import { downloadLink } from './download';
import { logError, SAMPLE_FAILED, userMessage } from './errors';
import { formatDuration, formatTilt, formatTurn, plural } from './format';
import { defaultSamplePages, estimateTryMs, formatPageRanges, parsePageRanges } from './sample';
import { type Summary, summarize } from './summary';

export interface ReviewOptions {
  preview: PdfPreview;
  /** File name without `.pdf`, for the sample download. */
  stem: string;
  /** How many OCR workers a try would use now, for its time estimate. */
  workers(): number;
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
  /** Stop any try, close the comparison, and free the page images. */
  dispose(): void;
}

/** A finished try: its pages (0-based, in the original), and the searchable PDF it made. */
interface Tried {
  pages: number[];
  result: SampleResult;
  summary: Summary;
  /** Object URLs of the page images drawn so far: `o<page>` the original's, `r<k>` the result's. */
  images: Map<string, string>;
}

const pixels = (cssWidth: number) => Math.round(cssWidth * Math.min(2, globalThis.devicePixelRatio || 1));

let reviews = 0;

function template(id: string): HTMLElement {
  const tpl = document.getElementById(id);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`#${id} is missing from index.html`);
  return tpl.content.firstElementChild?.cloneNode(true) as HTMLElement;
}

/** How a page read, labelled the same way as the summary after converting (summarize decides). */
function scoreText(point: Summary['series'][number]): string {
  if (point.kind === 'failed') return "Couldn't be read, kept as it was";
  if (point.kind === 'kept') return 'Already had real text, kept as is';
  if (point.kind === 'blank') return 'No text found';
  const tilt =
    (point.rotation ? `, read ${formatTurn(point.rotation)}` : '') +
    (point.skew ? `, ${formatTilt(point.skew)}` : '');
  return `${Math.round(point.confidence ?? 0)}% confidence${tilt}${point.kind === 'low' ? ' - worth checking' : ''}`;
}

export function createReview({ preview, stem, workers, runSample }: ReviewOptions): Review {
  const element = template('review-tpl');
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const form = q<HTMLFormElement>('.range');
  const input = q<HTMLInputElement>('.range-input');
  const hint = q<HTMLElement>('.range-hint');
  const tryButton = q<HTMLButtonElement>('.try');
  const cancelButton = q<HTMLButtonElement>('.try-cancel');
  const status = q<HTMLElement>('.sample-status');
  const bar = q<HTMLProgressElement>('.sample-progress');
  const download = q<HTMLElement>('.sample-download');
  const dialog = q<HTMLDialogElement>('.compare');
  const title = q<HTMLElement>('.compare-title');
  const position = q<HTMLElement>('.compare-position');
  const score = q<HTMLElement>('.compare-score');
  const pagesBox = q<HTMLElement>('.compare-pages');
  const [originalPane, resultPane] = element.querySelectorAll<HTMLElement>('.compare-pane');
  const [originalImage, resultImage] = element.querySelectorAll<HTMLImageElement>('.compare-image');
  const [originalBox, resultBox] = element.querySelectorAll<HTMLElement>('.compare-page');
  const [originalText, resultText] = element.querySelectorAll<HTMLElement>('.textLayer');
  const originalCaption = q<HTMLElement>('.compare-pane.original figcaption');
  const showText = q<HTMLInputElement>('.show-text');
  const prevButton = q<HTMLButtonElement>('.compare-prev');
  const nextButton = q<HTMLButtonElement>('.compare-next');
  if (
    !originalPane ||
    !resultPane ||
    !originalImage ||
    !resultImage ||
    !originalBox ||
    !resultBox ||
    !originalText ||
    !resultText
  )
    throw new Error('review-tpl is incomplete');
  const textLayers = [originalText, resultText];

  const id = `review-${++reviews}`;
  hint.id = `${id}-hint`;
  input.setAttribute('aria-describedby', hint.id);
  title.id = `${id}-title`;
  dialog.setAttribute('aria-labelledby', title.id);

  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };

  // --- Typing the pages ------------------------------------------------------------------------

  let picked: number[] = [];
  let running = false;
  const sync = () => {
    tryButton.textContent = picked.length ? `Try ${plural(picked.length, 'page')}` : 'Try pages';
    // Disabled while the pages can't be read (so Enter can't submit them either). While a try runs
    // the button stays focusable instead: disabling it would drop keyboard focus.
    tryButton.disabled = !picked.length;
    if (running) tryButton.setAttribute('aria-disabled', 'true');
    else tryButton.removeAttribute('aria-disabled');
    cancelButton.hidden = !running;
  };
  // The hint says how many pages and about how long, or what is wrong. It turns into an error (red,
  // aria-invalid) only once the visitor has left the field (:user-invalid), not mid-typing.
  const markInvalid = () => input.setAttribute('aria-invalid', String(input.matches(':user-invalid')));
  const check = () => {
    const parsed = parsePageRanges(input.value, preview.pageCount);
    if ('error' in parsed) {
      picked = [];
      input.setCustomValidity(parsed.error);
      hint.textContent = parsed.error;
    } else {
      picked = parsed.pages;
      input.setCustomValidity('');
      const time = formatDuration(estimateTryMs(picked.length, workers()));
      hint.textContent = `${plural(picked.length, 'page')} - about ${time}`;
    }
    markInvalid();
    sync();
  };
  input.value = formatPageRanges(defaultSamplePages(preview.pageCount));
  check();
  input.addEventListener('input', check);
  input.addEventListener('change', markInvalid);
  input.addEventListener('blur', markInvalid);

  // --- Trying them -----------------------------------------------------------------------------

  let sampleRun: AbortController | null = null;
  let tried: Tried | null = null;
  let sampleUrl: string | null = null;

  const progressText = () => {
    let firstPageAt = 0;
    return ({ stage, done, total }: OcrProgress): string => {
      switch (stage) {
        case 'downloading':
          return total
            ? `Downloading OCR engine - ${Math.min(99, Math.floor((done / total) * 100))}%`
            : 'Getting ready';
        case 'recognizing': {
          // Time left as the conversion shows it: measured from the pages read so far.
          if (done === 1) firstPageAt = performance.now();
          const left =
            done >= 3 && done < total
              ? ` - about ${formatDuration(((performance.now() - firstPageAt) / (done - 1)) * (total - done))} left`
              : '';
          return `Reading page ${Math.min(done + 1, total)} of ${total}${left}`;
        }
        case 'assembling':
        case 'saving':
          return 'Building the sample PDF';
        default:
          return 'Starting OCR engine';
      }
    };
  };
  /** The bar beside that text: how much is downloaded or read; full while the sample is built. */
  const showProgress = ({ stage, done, total }: OcrProgress) => {
    if ((stage === 'downloading' || stage === 'recognizing') && total) bar.value = done / total;
    else if (stage === 'assembling' || stage === 'saving') bar.value = 1;
    else bar.removeAttribute('value'); // working, amount unknown
  };

  /** Let go of the last try's result: its comparison, page images and sample PDF. */
  const forgetTry = () => {
    if (tried) {
      const { result, images } = tried;
      tried = null;
      pairRun?.abort();
      if (dialog.open) dialog.close();
      void result.close().catch(() => {});
      for (const url of images.values()) URL.revokeObjectURL(url);
    }
    if (sampleUrl) URL.revokeObjectURL(sampleUrl);
    sampleUrl = null;
    download.replaceChildren();
  };

  /** Cancel hides when a try ends: keep keyboard focus nearby, on Try, or on the pages while Try can't be used. */
  const focusNearCancel = () => (tryButton.disabled ? input : tryButton).focus();

  /** Offer the finished try: its comparison and sample PDF. Returns the button that opens the comparison. */
  const showTry = (done: Tried, pdf: Uint8Array): HTMLButtonElement => {
    tried = done;
    at = 0;
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'btn compare-open';
    compare.textContent = 'Compare pages';
    compare.addEventListener('click', openCompare);
    const link = downloadLink(
      new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
      `${stem}-sample.pdf`,
      'Sample PDF',
    );
    sampleUrl = link.href;
    const note = document.createElement('span');
    note.textContent = 'Open it in your PDF reader to try search and copy-paste.';
    download.replaceChildren(compare, link, note);
    return compare;
  };

  form.addEventListener(
    'submit',
    async (event) => {
      event.preventDefault();
      const pages = picked;
      if (!pages.length || running) return;
      forgetTry();
      const run = new AbortController();
      sampleRun = run;
      running = true;
      sync();
      status.classList.remove('error');
      status.textContent = 'Getting ready';
      bar.removeAttribute('value');
      bar.hidden = false;
      const describe = progressText();
      try {
        const pdf = await preview.extractPages(pages);
        if (run.signal.aborted) return;
        const result = await runSample(
          pdf,
          (progress) => {
            if (run.signal.aborted) return;
            status.textContent = describe(progress);
            showProgress(progress);
          },
          run.signal,
        );
        if (run.signal.aborted) return;
        const summary = summarize(result, { inputBytes: 0, elapsedMs: 0, workMs: 0, languages: [] });
        const view = await preview.openResult(result.pdf);
        if (run.signal.aborted) {
          void view.close().catch(() => {});
          return;
        }
        const compare = showTry({ pages, result: view, summary, images: new Map() }, result.pdf);
        // Cancel is about to hide. Focus moves to Compare first, so closing the comparison returns there.
        if (document.activeElement === cancelButton) compare.focus();
        const average = summary.averageConfidence;
        status.textContent =
          average === null ? 'Sample ready' : `Sample ready - average confidence ${Math.round(average)}%`;
        // Straight to the comparison, unless the visitor has gone elsewhere meanwhile.
        if (document.visibilityState === 'visible' && !document.querySelector('dialog:modal')) openCompare();
      } catch (error) {
        if (run.signal.aborted) return;
        logError(error);
        status.classList.add('error');
        status.textContent = userMessage(error, SAMPLE_FAILED);
      } finally {
        if (sampleRun === run) {
          sampleRun = null;
          running = false;
          bar.hidden = true;
          if (document.activeElement === cancelButton) focusNearCancel();
          sync();
        }
      }
    },
    listen,
  );

  cancelButton.addEventListener(
    'click',
    () => {
      focusNearCancel();
      bar.hidden = true;
      sampleRun?.abort();
      status.classList.remove('error');
      status.textContent = 'Try cancelled';
    },
    listen,
  );

  // --- Comparing: one page at a time, as scanned and as searchable -------------------------------

  let at = 0;
  let pairRun: AbortController | null = null;
  /** Each box's shown page width in points: its text layer is scaled to the box from it. */
  const pageWidths = new Map<HTMLElement, number>();
  const scaleText = () => {
    for (const [box, width] of pageWidths)
      box.style.setProperty('--total-scale-factor', String(box.clientWidth / width));
  };
  const resized = new ResizeObserver(scaleText);
  resized.observe(originalBox);
  resized.observe(resultBox);

  /**
   * Show `img` the page `draw` makes, drawn once per try and kept until the try is let go of. A page
   * drawn before replaces the one shown at once; otherwise the box is emptied until the page is
   * drawn, and then fades in (components.css).
   */
  const drawInto = (img: HTMLImageElement, key: string, draw: () => Promise<Blob>, run: AbortController) => {
    const current = tried;
    const cached = current?.images.get(key);
    if (cached) {
      img.src = cached;
      return;
    }
    img.removeAttribute('src');
    draw().then(
      (blob) => {
        if (tried !== current || !current) return; // that try was let go of meanwhile
        // Coming back to a page while its first drawing was still running draws it again: keep the first.
        let url = current.images.get(key);
        if (!url) {
          url = URL.createObjectURL(blob);
          current.images.set(key, url);
        }
        if (pairRun === run) img.src = url;
      },
      () => {}, // skipped (moved on) or not drawable: the empty page box stays
    );
  };

  const setNavigation = (k: number, count: number) => {
    prevButton.disabled = k === 0;
    nextButton.disabled = k === count - 1;
  };

  const showPair = (k: number) => {
    if (!tried) return;
    const { pages, result, summary } = tried;
    const index = pages[k];
    if (index === undefined) return;
    at = k;
    pairRun?.abort(); // the pages not drawn yet for the previous pair
    const run = new AbortController();
    pairRun = run;

    const number = (index + 1).toLocaleString();
    title.textContent = `Page ${number}`;
    position.textContent = pages.length > 1 ? `${k + 1} of ${pages.length}` : '';
    const point = summary.series[k];
    score.textContent = point ? scoreText(point) : '';
    score.classList.toggle('low', point?.kind === 'low' || point?.kind === 'failed');
    originalImage.alt = `Page ${number} as scanned`;
    // Keyboard focus stays on Previous/Next until the end, then moves to the other one.
    const focused = document.activeElement;
    setNavigation(k, pages.length);
    if (focused === prevButton && prevButton.disabled) nextButton.focus();
    if (focused === nextButton && nextButton.disabled) prevButton.focus();

    pagesBox.scrollTop = 0; // another page starts at its top, as in a PDF reader
    for (const layer of textLayers) layer.classList.remove('selecting');
    // As pdf.js's viewer does: an element past the text for a drag to end on, so selecting into the
    // margin doesn't jump to selecting the whole page.
    const endText = (layer: HTMLElement) => {
      const end = document.createElement('div');
      end.className = 'endOfContent';
      layer.append(end);
    };
    /**
     * Fit a side's text to its box once pdf.js has placed it: the box takes that page's own shape, the
     * layer its scale. Text that couldn't be placed is cleared, not left from the previous page. A side
     * without text keeps its scan in view under "Show text" (components.css). Resolves to whether the
     * side has text, or null if that is unknown.
     */
    const placeText = async (
      pane: HTMLElement,
      box: HTMLElement,
      layer: HTMLElement,
      placing: Promise<PageSize>,
    ) => {
      let hasText: boolean | null = null;
      try {
        const { width, height } = await placing;
        if (run.signal.aborted) return null;
        box.style.aspectRatio = `${width} / ${height}`;
        pageWidths.set(box, width);
        scaleText();
        endText(layer);
        hasText = Boolean(layer.textContent?.trim());
      } catch (error) {
        if (run.signal.aborted) return null;
        logError(error);
        layer.replaceChildren();
      }
      pane.classList.toggle('no-text', !hasText);
      return hasText;
    };
    void placeText(resultPane, resultBox, resultText, result.renderTextLayer(k, resultText, run.signal));
    // The original as selectable as the file itself is (ADR 42). A page with no text says so, so an
    // unselectable side reads as a fact about the file rather than a limit of this view.
    void placeText(
      originalPane,
      originalBox,
      originalText,
      preview.renderTextLayer(index, originalText, run.signal),
    ).then((hasText) => {
      if (!run.signal.aborted)
        originalCaption.textContent = hasText === false ? 'Original - no text to select' : 'Original';
    });
    const width = pixels(resultBox.clientWidth || 480);
    drawInto(originalImage, `o${index}`, () => preview.renderPage(index, width, run.signal), run);
    drawInto(resultImage, `r${k}`, () => result.renderPage(k, width, run.signal), run);
  };

  function openCompare() {
    if (!tried || dialog.open || !element.isConnected) return;
    // Previous and Next as they will be before the dialog picks what to focus. Next has autofocus;
    // disabled (a one-page try), it can't take focus, so the dialog gives it to Close.
    setNavigation(at, tried.pages.length);
    dialog.showModal();
    showPair(at);
  }

  prevButton.addEventListener('click', () => showPair(at - 1), listen);
  nextButton.addEventListener('click', () => showPair(at + 1), listen);
  dialog.addEventListener(
    'keydown',
    (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return; // Shift+arrows select text
      if (event.key === 'ArrowLeft' && !prevButton.disabled) showPair(at - 1);
      else if (event.key === 'ArrowRight' && !nextButton.disabled) showPair(at + 1);
      else return;
      event.preventDefault();
    },
    listen,
  );
  showText.addEventListener('change', () => dialog.classList.toggle('show-text', showText.checked), listen);
  // While a drag selects text, the end element covers the layer (see the CSS) so the selection
  // follows the pointer instead of jumping.
  for (const layer of textLayers) {
    layer.addEventListener('pointerdown', () => layer.classList.add('selecting'), listen);
  }
  document.addEventListener(
    'pointerup',
    () => {
      for (const layer of textLayers) layer.classList.remove('selecting');
    },
    listen,
  );
  // A right-click on a page opens the browser's menu only for text already selected, to copy or look
  // it up: on a bare page its items are about the web page, not this one (ADR 43). Safari selects
  // the word under the pointer as it opens; that goes too. Touch is left alone: a long press is how
  // text is selected there.
  let quietMenu = false;
  for (const box of [originalBox, resultBox]) {
    box.addEventListener(
      'pointerdown',
      (event) => (quietMenu = event.pointerType === 'mouse' && (getSelection()?.isCollapsed ?? true)),
      listen,
    );
    box.addEventListener(
      'contextmenu',
      (event) => {
        if (!quietMenu) return;
        event.preventDefault();
        getSelection()?.removeAllRanges();
      },
      listen,
    );
  }
  // Close with an exit transition; Esc goes through the same path.
  q<HTMLButtonElement>('.compare-close').addEventListener('click', () => void closeAnimated(dialog), listen);
  dialog.addEventListener(
    'cancel',
    (event) => {
      event.preventDefault();
      void closeAnimated(dialog);
    },
    listen,
  );
  dialog.addEventListener('close', () => pairRun?.abort(), listen);

  return {
    element,
    invalidate() {
      if (!sampleRun && !tried) return; // nothing tried yet
      sampleRun?.abort();
      forgetTry();
      status.classList.remove('error');
      status.textContent = 'Settings changed - try again to see how the pages read now.';
    },
    dispose() {
      lifetime.abort();
      sampleRun?.abort();
      resized.disconnect();
      forgetTry();
    },
  };
}
