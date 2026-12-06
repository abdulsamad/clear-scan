// The review step before converting a file: type the pages to try, as in a browser's print dialog,
// try OCR on just those, then compare each page as scanned with the searchable result, side by side
// (ADR 14, 36; the comparison itself is compare.ts). No page is drawn until a try has finished, so a
// file of any length opens at once.

import type { OcrProgress, OcrResult, PdfPreview, SampleResult } from '@clearscan/core';
import { type Compare, createCompare } from './compare';
import { downloadLink } from './download';
import { logError, SAMPLE_FAILED, userMessage } from './errors';
import { formatDuration, plural } from './format';
import { languageName, openLanguagePicker, selectedLanguages } from './languages';
import { defaultSamplePages, estimateTryMs, formatPageRanges, parsePageRanges } from './sample';
import { languageMayBeWrong, summarize } from './summary';
import { languageHintText } from './wording';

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

/** A finished try: the searchable PDF it made, and the comparison of its pages with the original's. */
interface Tried {
  result: SampleResult;
  compare: Compare;
}

let reviews = 0;

function template(id: string): HTMLElement {
  const tpl = document.getElementById(id);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`#${id} is missing from index.html`);
  return tpl.content.firstElementChild?.cloneNode(true) as HTMLElement;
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

  const id = `review-${++reviews}`;
  hint.id = `${id}-hint`;
  input.setAttribute('aria-describedby', hint.id);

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
      const { result, compare } = tried;
      tried = null;
      compare.dispose(); // closes it, frees its page images
      void result.close().catch(() => {});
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
    element.append(done.compare.element);
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'btn compare-open';
    compare.textContent = 'Compare pages';
    compare.addEventListener('click', () => tried?.compare.open());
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
        // Page k of the sample is the k-th page tried: each is compared with its own page of the file.
        const steps = pages.map((original, k) => ({ original, result: k, point: summary.series[k] }));
        const compare = showTry(
          {
            result: view,
            compare: createCompare({ original: preview, result: view, steps, unit: 'tried page' }),
          },
          result.pdf,
        );
        // Cancel is about to hide. Focus moves to Compare first, so closing the comparison returns there.
        if (document.activeElement === cancelButton) compare.focus();
        const average = summary.averageConfidence;
        status.textContent =
          average === null ? 'Sample ready' : `Sample ready - average confidence ${Math.round(average)}%`;
        if (languageMayBeWrong(summary)) {
          // The sentence and the way out sit in the status line, which a change of languages replaces
          // ("Settings changed - try again ..."): the hint goes with the try it was about.
          const change = document.createElement('button');
          change.type = 'button';
          change.className = 'link accent';
          change.textContent = 'Change language';
          change.setAttribute('aria-haspopup', 'dialog');
          change.addEventListener('click', openLanguagePicker);
          status.append(`. ${languageHintText(selectedLanguages().map(languageName), 'try')} `, change);
        }
        // Straight to the comparison, unless the visitor has gone elsewhere meanwhile.
        if (document.visibilityState === 'visible' && !document.querySelector('dialog:modal'))
          tried?.compare.open();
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

  return {
    element,
    invalidate() {
      if (!sampleRun && !tried) return; // nothing tried yet
      // The status line's "Change language" goes with it: keep keyboard focus nearby.
      const hadFocus = status.contains(document.activeElement);
      sampleRun?.abort();
      forgetTry();
      status.classList.remove('error');
      status.textContent = 'Settings changed - try again to see how the pages read now.';
      if (hadFocus) (tryButton.disabled ? input : tryButton).focus();
    },
    dispose() {
      lifetime.abort();
      sampleRun?.abort();
      forgetTry();
    },
  };
}
