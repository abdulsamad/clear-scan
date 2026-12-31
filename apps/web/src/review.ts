// The review step before converting a file: type the pages to try, as in a browser's print dialog,
// try OCR on just those, then compare each page as scanned with the searchable result, side by side
// (ADR 14, 36; the comparison itself is compare.ts). No page is drawn until a try has finished, so a
// file of any length opens at once. The card shows either the pages to pick or the last try, never both.

import type { OcrProgress, OcrResult, PdfPreview, SampleResult } from '@clearscan/core';
import { type Compare, createCompare } from './compare';
import { logError, SAMPLE_FAILED, userMessage } from './errors';
import { formatDuration, plural } from './format';
import { languageName, openLanguagePicker, selectedLanguages } from './languages';
import {
  askForPages,
  defaultSamplePages,
  estimateTryMs,
  formatPageRanges,
  nextSamplePages,
  parsePageRanges,
  triedText,
} from './sample';
import { languageMayBeWrong, renderPageCheck, summarize, type Summary } from './summary';
import { convertLabel, languageHintText } from './wording';

export interface ReviewOptions {
  preview: PdfPreview;
  /** File name without `.pdf`, for the comparison's header. */
  stem: string;
  /** How many OCR workers a try would use now, for its time estimate. */
  workers(): number;
  /** Run OCR on a small PDF of the picked pages (the normal pipeline, without saving progress). */
  runSample(
    pdf: Uint8Array,
    onProgress: (progress: OcrProgress) => void,
    signal: AbortSignal,
  ): Promise<OcrResult>;
  /** Convert the whole file: offered beside a tried page. */
  convert(): void;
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
  /** 0-based, in the file. */
  pages: readonly number[];
  summary: Summary;
  result: SampleResult;
  compare: Compare;
  /** Opens the comparison. */
  button: HTMLButtonElement;
}

/** What the card shows: the pages to pick, the same while they are read, or how the last try went. */
type State = 'pick' | 'running' | 'result';

let reviews = 0;

function template(id: string): HTMLElement {
  const tpl = document.getElementById(id);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`#${id} is missing from index.html`);
  return tpl.content.firstElementChild?.cloneNode(true) as HTMLElement;
}

export function createReview({ preview, stem, workers, runSample, convert }: ReviewOptions): Review {
  const element = template('review-tpl');
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const form = q<HTMLFormElement>('.range');
  const input = q<HTMLInputElement>('.range-input');
  const question = q<HTMLLabelElement>('.range-heading label');
  const help = q<HTMLElement>('.range-help');
  const hint = q<HTMLElement>('.range-hint');
  const tryButton = q<HTMLButtonElement>('.try');
  const cancelButton = q<HTMLButtonElement>('.try-cancel');
  const backButton = q<HTMLButtonElement>('.try-back');
  const status = q<HTMLElement>('.sample-status');
  const bar = q<HTMLProgressElement>('.sample-progress');
  const outcome = q<HTMLElement>('.sample-result');

  const id = `review-${++reviews}`;
  question.htmlFor = input.id = `${id}-pages`;
  help.id = `${id}-help`;
  hint.id = `${id}-hint`;
  input.setAttribute('aria-describedby', `${help.id} ${hint.id}`);

  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };

  // --- Typing the pages ------------------------------------------------------------------------

  let picked: number[] = [];
  let state: State = 'pick';
  let sampleRun: AbortController | null = null;
  /** Kept until another try has a result, so one that is cancelled or fails loses nothing. */
  let tried: Tried | null = null;
  /** Every page tried with these settings: the next try is filled in with others. */
  const seen = new Set<number>();

  const sync = () => {
    const running = state === 'running';
    const pages = picked.length ? plural(picked.length, 'page') : 'pages';
    const again = !running && picked.length && seen.size === preview.pageCount ? ' again' : '';
    tryButton.textContent = `${running ? 'Trying' : 'Try'} ${pages}${again}`;
    // Disabled while the pages can't be read (so Enter can't submit them either). While a try runs
    // the button stays focusable instead: disabling it would drop keyboard focus.
    tryButton.disabled = !picked.length;
    if (running) tryButton.setAttribute('aria-disabled', 'true');
    else tryButton.removeAttribute('aria-disabled');
    input.readOnly = running;
    cancelButton.hidden = bar.hidden = !running;
    backButton.hidden = running || !tried;
  };
  /** Asked anew whenever the pages are shown, never while they are typed: the example would change under them. */
  const ask = () => {
    const { heading, before, example, after } = askForPages(preview.pageCount, seen, picked);
    question.textContent = heading;
    const shown = document.createElement('b');
    shown.textContent = example;
    help.replaceChildren(before, shown, after);
  };
  const show = (next: State) => {
    if (next === 'pick') ask();
    state = element.dataset.state = next;
    form.hidden = next === 'result';
    outcome.hidden = next !== 'result';
    sync();
  };
  const say = (text: string, error = false) => {
    status.classList.toggle('error', error);
    status.textContent = text;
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
  const fill = (pages: readonly number[]) => {
    input.value = formatPageRanges(pages);
    check();
  };
  fill(defaultSamplePages(preview.pageCount));
  show('pick');
  input.addEventListener('input', check);
  input.addEventListener('change', markInvalid);
  input.addEventListener('blur', markInvalid);

  // --- Trying them -----------------------------------------------------------------------------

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
          return 'Getting the result ready';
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

  /** Let go of the last try's result: its comparison and page images. */
  const forgetTry = () => {
    if (tried) {
      const { result, compare } = tried;
      tried = null;
      compare.dispose(); // closes it, frees its page images
      void result.close().catch(() => {});
    }
    outcome.replaceChildren();
  };

  /** What had focus is about to hide: keep it on Try, or on the pages while Try can't be used. */
  const focusTry = () => (tryButton.disabled ? input : tryButton).focus();

  const button = (className: string, text: string, press: () => void) => {
    const made = document.createElement('button');
    made.type = 'button';
    made.className = className;
    made.textContent = text;
    made.addEventListener('click', press);
    return made;
  };

  /** Back to picking, with pages not tried yet filled in. */
  const pickOthers = () => {
    const next = nextSamplePages(preview.pageCount, seen);
    if (next.length) fill(next);
    say('');
    show('pick');
    // Not the field under a finger: a keyboard would cover the button, and the pages are filled in.
    if (matchMedia('(pointer: coarse)').matches) return focusTry();
    input.focus();
    input.select();
  };

  /** From the comparison: once it has closed, as the browser moves focus itself then. */
  const afterClosing = (act: () => void) => async () => {
    await tried?.compare.close();
    if (!lifetime.signal.aborted) act();
  };

  /** Show the last try as a converted file is shown (ADR 59, 72): how it read, the comparison, the chart. */
  const showTried = ({ pages, summary }: Tried) => {
    const average = summary.averageConfidence;
    say(triedText(pages) + (average === null ? '' : ` - average confidence ${Math.round(average)}%`));
    if (languageMayBeWrong(summary)) {
      // In the status line, which a change of languages replaces ("Settings changed - try again ..."):
      // the hint goes with the try it was about.
      const change = button('link accent', 'Change language', openLanguagePicker);
      change.setAttribute('aria-haspopup', 'dialog');
      status.append(`. ${languageHintText(selectedLanguages().map(languageName), 'try')} `, change);
    }
    show('result');
  };

  /** A finished try takes the place of the one before it. */
  const takeResult = (pages: readonly number[], result: SampleResult, summary: Summary): Tried => {
    forgetTry();
    for (const page of pages) seen.add(page);
    const [action, all] = convertLabel(preview.pageCount);
    const convertAll = button('btn primary compare-export', action, afterClosing(convert));
    const count = document.createElement('span');
    count.textContent = all;
    convertAll.append(count);
    convertAll.insertAdjacentHTML(
      'beforeend',
      '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    );
    // A try of the whole file leaves no other pages.
    const others = pages.length < preview.pageCount;
    const othersText = seen.size < preview.pageCount ? 'Try different pages' : 'Try pages again';
    const compare = createCompare({
      original: preview,
      result,
      // Page k of the sample is the k-th page tried: each is compared with its own page of the file.
      steps: pages.map((original, k) => ({ original, result: k, point: summary.series[k] })),
      name: `${stem}.pdf`,
      unit: 'tried page',
      actions: [convertAll],
      otherPages: others
        ? button('btn compare-other', othersText, afterClosing(pickOthers))
        : undefined,
    });
    const open = button('btn compare-open', 'Compare pages', () => compare.open());
    const actions = document.createElement('div');
    actions.className = 'sample-actions';
    actions.append(open);
    if (others) actions.append(button('btn', othersText, pickOthers));
    outcome.append(actions, renderPageCheck(summary, async (page) => compare.open(page - 1)) ?? '');
    element.append(compare.element);
    return (tried = { pages, summary, result, compare, button: open });
  };

  /** Stop the try that is running, if any: nothing it still does shows. */
  const stopRun = () => {
    sampleRun?.abort();
    sampleRun = null;
  };

  form.addEventListener(
    'submit',
    async (event) => {
      event.preventDefault();
      const pages = picked;
      if (!pages.length || state === 'running') return;
      const run = new AbortController();
      sampleRun = run;
      say('Getting ready');
      bar.removeAttribute('value');
      show('running');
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
        const summary = summarize(result, {
          inputBytes: 0,
          elapsedMs: 0,
          workMs: 0,
          languages: [],
          numbers: pages.map((index) => index + 1),
        });
        const view = await preview.openResult(result.pdf);
        if (run.signal.aborted) {
          void view.close().catch(() => {});
          return;
        }
        sampleRun = null;
        const done = takeResult(pages, view, summary);
        // The form is about to hide. Focus goes to Compare, so closing the comparison returns there.
        const hadFocus = form.contains(document.activeElement);
        showTried(done);
        if (hadFocus) done.button.focus();
        // Straight to the comparison, unless the visitor has gone elsewhere meanwhile.
        if (document.visibilityState === 'visible' && !document.querySelector('dialog:modal'))
          done.compare.open();
      } catch (error) {
        if (run.signal.aborted) return;
        sampleRun = null;
        logError(error);
        if (document.activeElement === cancelButton) focusTry();
        say(userMessage(error, SAMPLE_FAILED), true);
        show('pick');
      }
    },
    listen,
  );

  cancelButton.addEventListener(
    'click',
    () => {
      stopRun();
      focusTry();
      say('Try cancelled');
      show('pick');
    },
    listen,
  );

  backButton.addEventListener(
    'click',
    () => {
      if (!tried) return;
      showTried(tried);
      tried.button.focus();
    },
    listen,
  );

  return {
    element,
    invalidate() {
      if (!sampleRun && !tried) return; // nothing tried yet
      const hadFocus = status.contains(document.activeElement) || outcome.contains(document.activeElement);
      stopRun();
      // The same pages again, to see the difference; or those typed meanwhile.
      if (state === 'result' && tried) fill(tried.pages);
      forgetTry();
      seen.clear();
      say('Settings changed - try again to see how the pages read now.');
      show('pick');
      if (hadFocus) focusTry();
    },
    dispose() {
      lifetime.abort();
      stopRun();
      forgetTry();
    },
  };
}
