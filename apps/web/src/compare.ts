// The comparison dialog: one page at a time, as scanned beside the searchable result, each side with its
// text selectable in place (ADR 36, 42, 43). Used after a try (review.ts, where the result is the
// sample's) and after a conversion (main.ts, where it is the whole file's, ADR 44). It works on core's
// PageViews, so it draws a tried page and a converted one the same way.

import type { PageSize, PageViews } from '@clearscan/core';
import { closeAnimated } from './dialog';
import { logError } from './errors';
import { formatTilt, formatTurn } from './format';
import type { PagePoint } from './summary';

/** One stop of the comparison: a page of the original, and the page of the result that shows it. */
export interface CompareStep {
  /** 0-based page in the original. */
  original: number;
  /** 0-based page in the result: a try's k-th page, or the same index for a whole file. */
  result: number;
  /** How the page read, for the score line; none leaves the line empty. */
  point: PagePoint | undefined;
}

export interface CompareOptions {
  original: PageViews;
  result: PageViews;
  /** The pages to step through, in order. */
  steps: readonly CompareStep[];
  /** Where the dialog first opens: an index into `steps`. */
  start?: number;
  /** The visitor closed the dialog (Close or Esc). Not called when `dispose()` closes it. */
  onClose?(): void;
}

export interface Compare {
  /** The dialog; its owner puts it in the page (a modal dialog shows over everything wherever it is). */
  readonly element: HTMLDialogElement;
  /** Open as a modal, at step `at` or where it was left. Does nothing if the dialog is not in the page. */
  open(at?: number): void;
  /** Close it, stop drawing, remove the dialog and free the page images. */
  dispose(): void;
}

const pixels = (cssWidth: number) => Math.round(cssWidth * Math.min(2, globalThis.devicePixelRatio || 1));

let compares = 0;

/** How a page read, labelled the same way as the summary after converting (summarize decides). */
export function scoreText(point: PagePoint): string {
  if (point.kind === 'failed') return "Couldn't be read, kept as it was";
  if (point.kind === 'kept') return 'Already had real text, kept as is';
  if (point.kind === 'blank') return 'No text found';
  const tilt =
    (point.rotation ? `, read ${formatTurn(point.rotation)}` : '') +
    (point.skew ? `, ${formatTilt(point.skew)}` : '');
  return `${Math.round(point.confidence ?? 0)}% confidence${tilt}${point.kind === 'low' ? ' - worth checking' : ''}`;
}

export function createCompare({ original, result, steps, start = 0, onClose }: CompareOptions): Compare {
  const tpl = document.getElementById('compare-tpl');
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error('#compare-tpl is missing from index.html');
  const dialog = tpl.content.firstElementChild?.cloneNode(true) as HTMLDialogElement;
  const q = <T extends Element>(selector: string) => dialog.querySelector(selector) as T;
  const title = q<HTMLElement>('.compare-title');
  const position = q<HTMLElement>('.compare-position');
  const score = q<HTMLElement>('.compare-score');
  const pagesBox = q<HTMLElement>('.compare-pages');
  const [originalPane, resultPane] = dialog.querySelectorAll<HTMLElement>('.compare-pane');
  const [originalImage, resultImage] = dialog.querySelectorAll<HTMLImageElement>('.compare-image');
  const [originalBox, resultBox] = dialog.querySelectorAll<HTMLElement>('.compare-page');
  const [originalText, resultText] = dialog.querySelectorAll<HTMLElement>('.textLayer');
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
    throw new Error('compare-tpl is incomplete');
  const textLayers = [originalText, resultText];
  title.id = `compare-${++compares}-title`;
  dialog.setAttribute('aria-labelledby', title.id);

  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };
  let disposed = false;

  let at = Math.min(Math.max(0, start), Math.max(0, steps.length - 1));
  let pairRun: AbortController | null = null;
  /** Object URLs of the page images drawn so far: `o<page>` the original's, `r<page>` the result's. */
  const images = new Map<string, string>();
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
   * Show `img` the page `draw` makes, drawn once and kept until the comparison is let go of. A page
   * drawn before replaces the one shown at once; otherwise the box is emptied until the page is
   * drawn, and then fades in (components.css).
   */
  const drawInto = (img: HTMLImageElement, key: string, draw: () => Promise<Blob>, run: AbortController) => {
    const cached = images.get(key);
    if (cached) {
      img.src = cached;
      return;
    }
    img.removeAttribute('src');
    draw().then(
      (blob) => {
        if (disposed) return; // let go of meanwhile
        // Coming back to a page while its first drawing was still running draws it again: keep the first.
        let url = images.get(key);
        if (!url) {
          url = URL.createObjectURL(blob);
          images.set(key, url);
        }
        if (pairRun === run) img.src = url;
      },
      () => {}, // skipped (moved on) or not drawable: the empty page box stays
    );
  };

  const setNavigation = (k: number) => {
    prevButton.disabled = k === 0;
    nextButton.disabled = k === steps.length - 1;
  };

  const showPair = (k: number) => {
    const step = steps[k];
    if (!step) return;
    const { original: index, result: resultIndex, point } = step;
    at = k;
    pairRun?.abort(); // the pages not drawn yet for the previous pair
    const run = new AbortController();
    pairRun = run;

    const number = (index + 1).toLocaleString();
    title.textContent = `Page ${number}`;
    position.textContent = steps.length > 1 ? `${k + 1} of ${steps.length}` : '';
    score.textContent = point ? scoreText(point) : '';
    score.classList.toggle('low', point?.kind === 'low' || point?.kind === 'failed');
    originalImage.alt = `Page ${number} as scanned`;
    // Keyboard focus stays on Previous/Next until the end, then moves to the other one.
    const focused = document.activeElement;
    setNavigation(k);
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
    void placeText(
      resultPane,
      resultBox,
      resultText,
      result.renderTextLayer(resultIndex, resultText, run.signal),
    );
    // The original as selectable as the file itself is (ADR 42). A page with no text says so, so an
    // unselectable side reads as a fact about the file rather than a limit of this view.
    void placeText(
      originalPane,
      originalBox,
      originalText,
      original.renderTextLayer(index, originalText, run.signal),
    ).then((hasText) => {
      if (!run.signal.aborted)
        originalCaption.textContent = hasText === false ? 'Original - no text to select' : 'Original';
    });
    const width = pixels(resultBox.clientWidth || 480);
    drawInto(originalImage, `o${index}`, () => original.renderPage(index, width, run.signal), run);
    drawInto(resultImage, `r${resultIndex}`, () => result.renderPage(resultIndex, width, run.signal), run);
  };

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
  dialog.addEventListener(
    'close',
    () => {
      pairRun?.abort();
      onClose?.();
    },
    listen,
  );

  return {
    element: dialog,
    open(to = at) {
      if (disposed || dialog.open || !dialog.isConnected || !steps.length) return;
      at = Math.min(Math.max(0, to), steps.length - 1);
      // Previous and Next as they will be before the dialog picks what to focus. Next has autofocus;
      // disabled (a single page), it can't take focus, so the dialog gives it to Close.
      setNavigation(at);
      dialog.showModal();
      showPair(at);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort(); // before closing: that close is not the visitor's
      pairRun?.abort();
      resized.disconnect();
      if (dialog.open) dialog.close();
      dialog.remove();
      for (const url of images.values()) URL.revokeObjectURL(url);
      images.clear();
    },
  };
}
