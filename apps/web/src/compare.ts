// The comparison dialog: one page at a time, as scanned beside the searchable result, each side with its
// text selectable in place (ADR 36, 42, 43). Used after a try (review.ts, where the result is the
// sample's) and after a conversion (main.ts, where it is the whole file's, ADR 44). It works on core's
// PageViews, so it draws a tried page and a converted one the same way. Its find box marks a word on
// both sides of the page shown and finds the other pages that have it (ADR 49). On a phone one side shows
// at a time, the result first, in the same place (ADR 66).

import type { PageSize, PageViews } from '@clearscan/core';
import { closeAnimated } from './dialog';
import { logError } from './errors';
import { type Folded, findMatches, fold, type Needle, needle, sameNeedle } from './find';
import { formatTilt, formatTurn } from './format';
import { type PagePoint, UNREAD_LABEL } from './summary';
import { type FindState, findAnnouncement, findStatusText, matchCountText } from './wording';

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
  /** What the steps are, for the find box: a converted file's pages (the default), or tried pages. */
  unit?: 'page' | 'tried page';
  /** The visitor closed the dialog (Close or Esc). Not called when `dispose()` closes it. */
  onClose?(): void;
}

export interface Compare {
  /** The dialog; its owner puts it in the page (a modal dialog shows over everything wherever it is). */
  readonly element: HTMLDialogElement;
  /** Open as a modal, at step `at` or where it was left. Does nothing if the dialog is not in the page. */
  open(at?: number): void;
  /** Close it, stop drawing and reading, remove the dialog and free the page images. */
  dispose(): void;
}

const pixels = (cssWidth: number) => Math.round(cssWidth * Math.min(2, globalThis.devicePixelRatio || 1));

let compares = 0;

/**
 * The highlight the find box marks matches with (`::highlight(compare-find)` in components.css). The
 * registry is the page's, but the dialog is modal, so only one comparison shows it at a time: it is
 * set while a dialog is open and taken out when it closes.
 */
const HIGHLIGHT = 'compare-find';
/** Custom highlights where the browser has them. Without, the counts and finding pages still work. */
const registry = typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights;
/** How long typing must pause before the find box's status is read out, so it isn't read per key. */
const ANNOUNCE_AFTER_MS = 500;
/** How long the note that a page is only an image stays, and how long a finger rests before it shows. */
const HINT_MS = 4000;
const LONG_PRESS_MS = 400;
/** How long the background loop folds pages read already before it yields (a frame is 16 ms). */
const FOLD_SLICE_MS = 8;

type Side = 0 | 1; // the original, the result
const SIDES = [0, 1] as const;

/** Text to search, folded (find.ts) when first needed and kept: without marks, and with if it differs. */
interface Haystack {
  readonly raw: string;
  /** Whether to keep where each folded character came from: for a layer shown, to place highlights. */
  readonly map: boolean;
  plain?: Folded;
  exact?: Folded;
}

/** A side's text as its text layer on screen holds it, and the text nodes the offsets point into. */
interface LayerText extends Haystack {
  readonly nodes: Text[];
  /** Where each node's text starts in `raw`. */
  readonly starts: number[];
}

function folded(hay: Haystack, marks: boolean): Folded {
  hay.plain ??= fold(hay.raw, false, hay.map);
  if (!marks || !hay.plain.stripped) return hay.plain;
  return (hay.exact ??= fold(hay.raw, true, hay.map));
}

/**
 * Whether `hay` is folded already for a query with (or without) marks of its own. A page read in the
 * background is folded by the reading loop, never by a key: a first query with an accent would
 * otherwise fold again, at once, every page already read with accents in it (about 100 ms for 600
 * pages on a fast Mac).
 */
const isFolded = (hay: Haystack, marks: boolean) =>
  hay.plain !== undefined && (!marks || !hay.plain.stripped || hay.exact !== undefined);

/** As the layer's caption says: no text to select is no text to search either. */
const hasText = (hay: Haystack) => hay.raw.trim() !== '';

/**
 * A text layer's text, as core's readText gives a page's: pdf.js's TextLayer puts each run of text in a
 * span and a <br> after a run that ends a line, so its text nodes in order, with a line break for each
 * <br>, are that text. `.endOfContent` (added here, empty) is left out.
 */
function readLayer(layer: HTMLElement): LayerText {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let raw = '';
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.classList.contains('endOfContent')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      starts.push(raw.length);
      nodes.push(node);
      raw += node.data;
    } else if (node.nodeName === 'BR') {
      raw += '\n';
    }
  }
  return { raw, map: true, nodes, starts };
}

/**
 * A range over characters [start, end) of a layer's text. A match starts and ends on a letter, never
 * on a line break, so both ends fall inside text nodes, which may differ: a match can cross spans.
 */
function rangeOf({ nodes, starts }: LayerText, start: number, end: number): Range {
  /** The last node starting at or before `offset` (before it, for an end), by bisection. */
  const nodeAt = (offset: number, isEnd: boolean) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const at = starts[mid] as number;
      if (at < offset || (!isEnd && at === offset)) low = mid;
      else high = mid - 1;
    }
    const node = nodes[low] as Text;
    return [node, Math.min(node.length, Math.max(0, offset - (starts[low] as number)))] as const;
  };
  const range = new Range();
  range.setStart(...nodeAt(start, false));
  range.setEnd(...nodeAt(end, true));
  return range;
}

/** How a page read, labelled the same way as the summary after converting (summarize decides). */
export function scoreText(point: PagePoint): string {
  if (point.kind === 'failed') return "Couldn't be read, kept as it was";
  if (point.kind === 'kept') return 'Already had real text, kept as is';
  if (point.kind === 'blank') return point.unreadInk ? UNREAD_LABEL : 'No text found';
  const tilt =
    (point.rotation ? `, read ${formatTurn(point.rotation)}` : '') +
    (point.skew ? `, ${formatTilt(point.skew)}` : '');
  return `${Math.round(point.confidence ?? 0)}% confidence${tilt}${point.kind === 'low' ? ' - worth checking' : ''}`;
}

export function createCompare({
  original,
  result,
  steps,
  start = 0,
  unit = 'page',
  onClose,
}: CompareOptions): Compare {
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
  const [originalCount, resultCount] = dialog.querySelectorAll<HTMLElement>('.compare-count');
  const originalLabel = q<HTMLElement>('.compare-pane.original .compare-label');
  const hint = q<HTMLElement>('.compare-hint');
  const showText = q<HTMLInputElement>('.show-text');
  const prevButton = q<HTMLButtonElement>('.compare-prev');
  const nextButton = q<HTMLButtonElement>('.compare-next');
  const closeButton = q<HTMLButtonElement>('.compare-close');
  const viewBox = q<HTMLElement>('.compare-view');
  const viewInputs = [...viewBox.querySelectorAll('input')];
  const findInput = q<HTMLInputElement>('.compare-query');
  const findPrev = q<HTMLButtonElement>('.compare-find-prev');
  const findNext = q<HTMLButtonElement>('.compare-find-next');
  const found = q<HTMLElement>('.compare-found');
  const announcer = q<HTMLElement>('.compare-announce');
  if (
    !originalPane ||
    !resultPane ||
    !originalImage ||
    !resultImage ||
    !originalBox ||
    !resultBox ||
    !originalText ||
    !resultText ||
    !originalCount ||
    !resultCount
  )
    throw new Error('compare-tpl is incomplete');
  const panes = [originalPane, resultPane] as const;
  const boxes = [originalBox, resultBox] as const;
  const textLayers = [originalText, resultText] as const;
  const counts = [originalCount, resultCount] as const;
  title.id = `compare-${++compares}-title`;
  dialog.setAttribute('aria-labelledby', title.id);
  for (const input of viewInputs) input.name = `compare-${compares}-view`;

  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };
  let disposed = false;

  let at = Math.min(Math.max(0, start), Math.max(0, steps.length - 1));
  let pairRun: AbortController | null = null;
  /** Settles once the pair on screen is drawn and its text laid out: reading other pages waits for it. */
  let pairSettled: Promise<unknown> = Promise.resolve();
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

  // --- Selecting on an image (ADR 42) -----------------------------------------------------------
  // Dragging over a page without text does nothing, which looks broken, so the page says why there.

  /** The original's page shown is known to have no text. */
  let imageOnly = false;
  /** Until a finger has rested long enough, and until the note shown goes. */
  let resting: ReturnType<typeof setTimeout> | undefined;
  let hinting: ReturnType<typeof setTimeout> | undefined;
  const hideHint = () => {
    clearTimeout(resting);
    clearTimeout(hinting);
    hint.classList.remove('shown');
  };
  /** Say it at the height of the pointer, kept inside the part of the page on screen. */
  const showHint = (clientY: number) => {
    clearTimeout(resting);
    clearTimeout(hinting);
    const page = originalBox.getBoundingClientRect();
    const view = pagesBox.getBoundingClientRect();
    const room = hint.offsetHeight / 2 + 8;
    const lowest = Math.min(page.bottom, view.bottom) - room;
    const y = Math.max(Math.max(page.top, view.top) + room, Math.min(clientY, lowest));
    hint.style.top = `${y - page.top}px`;
    hint.classList.add('shown');
    hinting = setTimeout(hideHint, HINT_MS);
  };

  // --- One side at a time, on a phone (ADR 66) ----------------------------------------------------
  // Both sides stay laid out in the same place, one of them hidden (components.css), so the scroll
  // position, the text layers and the counts hold for both. Side by side, the choice shows nothing.

  /** The side was last chosen by touch or mouse. Only then does the switch animate (ADR 39). */
  let byPointer = false;
  /** There is a choice of side: the switch is on screen. */
  const oneSide = () => getComputedStyle(viewBox).display !== 'none';
  const setView = (side: Side, animate = false) => {
    const value = side === 0 ? 'original' : 'result';
    for (const input of viewInputs) input.checked = input.value === value;
    dialog.toggleAttribute('data-instant', !animate);
    dialog.classList.toggle('view-original', side === 0);
    hideHint();
  };
  /** Asked of the choice, not of the pane: while one side fades into the other, both are visible. */
  const sideShows = (side: Side) => !oneSide() || dialog.classList.contains('view-original') === (side === 0);

  // --- Finding (ADR 49) ------------------------------------------------------------------------
  // The page shown is searched in its text layers on every key, with no delay; the others in the text
  // core reads for them in the background, which is the same text, so counts and highlights agree.

  const highlight = registry ? new Highlight() : null;
  let query: Needle | null = null;
  /** The page shown: each side's text once its layer is laid out, and the ranges of its matches there. */
  const shown: [LayerText | null, LayerText | null] = [null, null];
  let ranges: [Range[], Range[]] = [[], []];
  /** The text of the pages read in the background, by step: the original's and the result's. */
  const pages = new Map<number, [Haystack, Haystack]>();
  /** Matches on both sides of each page read, for the query typed. */
  let hits = new Map<number, number>();
  let reading: AbortController | null = null;
  /** Once the page moved to by find is laid out, bring its first match into view. */
  let reveal = false;
  let frame = 0;
  /** What the live region says, once it is said; and what waits to be said once typing pauses. */
  let spoken = '';
  let pending = '';
  let speaking: ReturnType<typeof setTimeout> | undefined;
  /** The last find arrow was pressed from the keyboard (a click with no pointer has detail 0). */
  let arrowByKeyboard = false;

  const matchesIn = (hay: Haystack, n: Needle) => findMatches(folded(hay, n.marks).text, n).length;
  /** Both sides of a page read in the background are folded for the query typed: it can be counted. */
  const pageFolded = (page: [Haystack, Haystack], n: Needle) =>
    isFolded(page[0], n.marks) && isFolded(page[1], n.marks);

  /** A side's matches on the page shown: null for a side without text, undefined while not known. */
  const sideCount = (side: Side): number | null | undefined => {
    if (!query) return undefined;
    const layer = shown[side];
    if (layer) return hasText(layer) ? ranges[side].length : null;
    const page = pages.get(at)?.[side];
    if (page && !hasText(page)) return null;
    if (page && isFolded(page, query.marks)) return matchesIn(page, query);
    return undefined;
  };

  /** Matches on both sides of step `k`, or undefined while its text isn't read or folded yet. */
  const stepHits = (k: number): number | undefined => {
    if (!query) return undefined;
    if (k === at && shown[0] && shown[1]) return ranges[0].length + ranges[1].length;
    let n = hits.get(k);
    const page = pages.get(k);
    if (n === undefined && page && pageFolded(page, query)) {
      n = matchesIn(page[0], query) + matchesIn(page[1], query);
      hits.set(k, n);
    }
    return n;
  };

  /** Where the find box stands, and the nearest pages with a match before and after the page shown. */
  const findState = () => {
    let searched = 0;
    let withMatch = 0;
    let place: number | null = null;
    let previous: number | null = null;
    let next: number | null = null;
    for (let k = 0; k < steps.length; k++) {
      const n = stepHits(k);
      if (n === undefined) continue;
      searched++;
      if (!n) continue;
      withMatch++;
      if (k < at) previous = k;
      else if (k === at) place = withMatch;
      else next ??= k;
    }
    const state: FindState = { unit, total: steps.length, searched, withMatch, position: place };
    return { state, previous, next };
  };

  /**
   * Read out `text` once it has stayed the same for a moment: typing isn't read key by key. The same
   * text asked for again (each frame while pages are read) keeps its wait instead of starting it over.
   */
  const say = (text: string) => {
    if (text && text === pending) return;
    clearTimeout(speaking);
    pending = '';
    if (!text) {
      spoken = announcer.textContent = '';
      return;
    }
    if (text === spoken) return;
    pending = text;
    speaking = setTimeout(() => {
      pending = '';
      spoken = announcer.textContent = text;
    }, ANNOUNCE_AFTER_MS);
  };

  /** Show the counts, the status and what the arrows can go to. Cheap: runs on every key. */
  const update = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    const countTexts = SIDES.map((side) => {
      const n = sideCount(side);
      const text = n === undefined ? '' : matchCountText(n);
      counts[side].textContent = text;
      counts[side].classList.toggle('found', Boolean(n));
      return text || null;
    });
    const { state, previous, next } = findState();
    found.textContent = query ? findStatusText(state) : '';
    findPrev.disabled = previous === null;
    findNext.disabled = next === null;
    // A focused arrow that has nowhere left to go hands focus on, as Previous and Next do: to the other
    // arrow, else back to the box for the keyboard. A tap goes to the page buttons instead, as the box
    // would open a phone's keyboard over the page just found.
    const focused = document.activeElement;
    const fallback = () =>
      arrowByKeyboard ? findInput : ([nextButton, prevButton].find((b) => !b.disabled) ?? closeButton);
    if (focused === findNext && findNext.disabled) (findPrev.disabled ? fallback() : findPrev).focus();
    if (focused === findPrev && findPrev.disabled) (findNext.disabled ? fallback() : findNext).focus();
    say(
      query
        ? findAnnouncement(title.textContent ?? '', countTexts[0] ?? null, countTexts[1] ?? null, state)
        : '',
    );
  };
  /** As update, at the next frame: pages read in the background report in at most once a frame. */
  const updateSoon = () => {
    frame ||= requestAnimationFrame(update);
  };

  /** Mark the query's matches on the page shown: rebuilt whenever the query, the page or a layer changes. */
  const rebuild = () => {
    ranges = [[], []];
    if (query) {
      for (const side of SIDES) {
        const layer = shown[side];
        if (!layer) continue;
        const { text, from, to } = folded(layer, query.marks);
        for (const [s, e] of findMatches(text, query)) {
          ranges[side].push(rangeOf(layer, from[s] as number, to[e - 1] as number));
        }
      }
    }
    if (!highlight) return;
    highlight.clear();
    for (const range of ranges.flat()) highlight.add(range);
  };

  /**
   * Scroll the pages so the first match shows (with `ifNoneShows`, only if none does yet). At once,
   * with no smooth scrolling: finding is a keyboard action, repeated often (ADR 39).
   */
  const showFirstMatch = (ifNoneShows: boolean) => {
    const view = pagesBox.getBoundingClientRect();
    let first: DOMRect | null = null;
    for (const range of SIDES.filter(sideShows).flatMap((side) => ranges[side])) {
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      if (ifNoneShows && rect.bottom > view.top && rect.top < view.bottom) return;
      if (!first || rect.top < first.top) first = rect;
    }
    if (!first || (first.top >= view.top && first.bottom <= view.bottom)) return;
    pagesBox.scrollTo({
      top: pagesBox.scrollTop + first.top - view.top - view.height / 3,
      behavior: 'instant',
    });
  };

  /**
   * The next step with work left for the query typed: its text to read, or to fold for the query (an
   * accent typed needs the pages folded with their marks too). From the page shown onwards, then from
   * the start; null when every page can be counted.
   */
  const nextWork = (): number | null => {
    if (!query) return null;
    for (let d = 0; d < steps.length; d++) {
      const k = (at + d) % steps.length;
      const page = pages.get(k);
      if (!page || !pageFolded(page, query)) return k;
    }
    return null;
  };

  /** Fold both sides of a page read for the query typed, so it can be counted. */
  const foldPage = (page: [Haystack, Haystack]) => {
    if (query) for (const hay of page) folded(hay, query.marks);
  };

  /**
   * Read the text of every page not read yet, one page (both sides at once) at a time, starting with
   * the page shown, and fold each for the query typed. Each step waits until the page on screen is
   * drawn and laid out, then yields: drawing (renderPage) and the page being looked at never wait
   * behind it. Pages read already but not folded for a new query are folded a few milliseconds' worth
   * at a time. Stops when the dialog closes or the box is emptied; what was read and folded is kept for
   * the life of the comparison.
   */
  const readPages = () => {
    if (reading || !query || disposed || !dialog.open || nextWork() === null) return;
    const run = new AbortController();
    reading = run;
    const { signal } = run;
    const textOf = (views: PageViews, index: number) =>
      views.readText(index, signal).catch((error: unknown) => {
        if (signal.aborted) throw error;
        logError(error);
        return ''; // as its layer shows it: a page whose text can't be read has none
      });
    void (async () => {
      try {
        for (;;) {
          await pairSettled;
          await new Promise((resolve) => setTimeout(resolve));
          if (signal.aborted) return;
          // Folding a page takes well under a millisecond: as many as fit in a slice go together,
          // rather than one per timer.
          const until = performance.now() + FOLD_SLICE_MS;
          let k = nextWork();
          let read = k === null ? undefined : pages.get(k);
          while (read && performance.now() < until) {
            foldPage(read);
            k = nextWork();
            read = k === null ? undefined : pages.get(k);
          }
          if (k === null || read) {
            updateSoon();
            if (k === null) return;
            continue; // the slice is used up: fold the rest after a yield
          }
          const step = steps[k] as CompareStep;
          const [o, r] = await Promise.all([textOf(original, step.original), textOf(result, step.result)]);
          if (signal.aborted) return;
          const page: [Haystack, Haystack] = [
            { raw: o, map: false },
            { raw: r, map: false },
          ];
          pages.set(k, page);
          foldPage(page);
          updateSoon();
        }
      } catch {
        // Stopped: closed, emptied or let go of.
      } finally {
        if (reading === run) reading = null;
      }
    })();
  };

  const stopReading = () => {
    reading?.abort();
    reading = null;
  };

  /** The dialog closed or is let go of: no highlight is left in the page, nothing is read or said. */
  const stopFinding = () => {
    stopReading();
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(speaking);
    pending = '';
    shown[0] = shown[1] = null;
    rebuild();
    if (registry && registry.get(HIGHLIGHT) === highlight) registry.delete(HIGHLIGHT);
  };

  /** If the side showing has no match on this page and the other one does, show that one. */
  const showSideWithMatch = () => {
    if (!oneSide()) return;
    const [side, other] = sideShows(1) ? ([1, 0] as const) : ([0, 1] as const);
    if (!ranges[side].length && ranges[other].length) setView(other);
  };

  const onQuery = () => {
    const typed = needle(findInput.value);
    if (sameNeedle(typed, query)) return; // a space at the end, say
    query = typed;
    hits = new Map();
    rebuild();
    update();
    if (!query) return stopReading();
    readPages();
    showSideWithMatch();
    // As a browser's find does while typing: if no match on this page shows, the first comes into view.
    showFirstMatch(true);
  };

  // --- Pages -----------------------------------------------------------------------------------

  /**
   * Show `img` the page `draw` makes, drawn once and kept until the comparison is let go of. A page
   * drawn before replaces the one shown at once; otherwise the box is emptied until the page is
   * drawn, and then fades in (components.css). Settles when the page shows (or won't).
   */
  const drawInto = (
    img: HTMLImageElement,
    key: string,
    draw: () => Promise<Blob>,
    run: AbortController,
  ): Promise<void> => {
    const cached = images.get(key);
    if (cached) {
      img.src = cached;
      return Promise.resolve();
    }
    img.removeAttribute('src');
    return draw().then(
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
    reveal = false;
    imageOnly = false;
    hideHint();

    const number = (index + 1).toLocaleString();
    title.textContent = `Page ${number}`;
    position.textContent = steps.length > 1 ? `${k + 1} of ${steps.length}` : '';
    score.textContent = point ? scoreText(point) : '';
    score.title = score.textContent; // cut short on one line when the header is narrow (components.css)
    score.classList.toggle('low', point?.kind === 'low' || point?.kind === 'failed');
    originalImage.alt = `Page ${number} as scanned`;
    // Keyboard focus stays on Previous/Next until the end, then moves to the other one.
    const focused = document.activeElement;
    setNavigation(k);
    if (focused === prevButton && prevButton.disabled) nextButton.focus();
    if (focused === nextButton && nextButton.disabled) prevButton.focus();

    pagesBox.scrollTop = 0; // another page starts at its top, as in a PDF reader
    for (const layer of textLayers) layer.classList.remove('selecting');
    // The previous page's highlights go at once; this page's counts show from its text if read already.
    shown[0] = shown[1] = null;
    rebuild();
    update();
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
     * without text keeps its scan in view under "Show text" (components.css). Then the find box searches
     * it. Resolves to whether the side has text, or null if that is unknown.
     */
    const placeText = async (side: Side, placing: Promise<PageSize>) => {
      const [pane, box, layer] = [panes[side], boxes[side], textLayers[side]];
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
      shown[side] = readLayer(layer);
      rebuild();
      update();
      return hasText;
    };
    const texts = [
      placeText(1, result.renderTextLayer(resultIndex, resultText, run.signal)),
      // The original as selectable as the file itself is (ADR 42). A page with no text says so, so an
      // unselectable side reads as a fact about the file rather than a limit of this view.
      placeText(0, original.renderTextLayer(index, originalText, run.signal)).then((hasText) => {
        if (!run.signal.aborted) {
          imageOnly = hasText === false;
          originalLabel.textContent = imageOnly ? 'Original - no text to select' : 'Original';
        }
        return hasText;
      }),
    ];
    const width = pixels(resultBox.clientWidth || 480);
    pairSettled = Promise.allSettled([
      ...texts,
      drawInto(originalImage, `o${index}`, () => original.renderPage(index, width, run.signal), run),
      drawInto(resultImage, `r${resultIndex}`, () => result.renderPage(resultIndex, width, run.signal), run),
    ]);
    void Promise.all(texts).then(() => {
      if (pairRun !== run || !reveal) return;
      reveal = false;
      showSideWithMatch();
      showFirstMatch(false);
    });
  };

  /** Move to the nearest page before or after this one with a match on either side. */
  const goToMatch = (direction: -1 | 1) => {
    const { previous, next } = findState();
    const k = direction < 0 ? previous : next;
    if (k === null) return;
    showPair(k);
    reveal = true;
  };

  prevButton.addEventListener('click', () => showPair(at - 1), listen);
  nextButton.addEventListener('click', () => showPair(at + 1), listen);
  for (const [arrow, direction] of [
    [findPrev, -1],
    [findNext, 1],
  ] as const) {
    arrow.addEventListener(
      'click',
      (event) => {
        arrowByKeyboard = event.detail === 0;
        goToMatch(direction);
      },
      listen,
    );
  }
  findInput.addEventListener('input', onQuery, listen);
  findInput.addEventListener(
    'keydown',
    (event) => {
      // An input method uses Enter and Esc to pick or drop what is being composed (Safari reports some
      // of those keys as 229 instead).
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.altKey && !event.ctrlKey && !event.metaKey) goToMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape' && findInput.value) {
        // Esc empties the box first, and the dialog stays open: cancelling the key stops the browser's
        // close request. Pressed again in the empty box, it closes the dialog as Esc does anywhere.
        event.preventDefault();
        findInput.value = '';
        onQuery();
      }
    },
    listen,
  );
  dialog.addEventListener(
    'keydown',
    (event) => {
      if (event.target === findInput) return; // typing wins: the arrows move the caret there
      if (viewInputs.includes(event.target as HTMLInputElement)) return; // they switch the side there
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return; // Shift+arrows select text
      if (event.key === 'ArrowLeft' && !prevButton.disabled) showPair(at - 1);
      else if (event.key === 'ArrowRight' && !nextButton.disabled) showPair(at + 1);
      else return;
      event.preventDefault();
    },
    listen,
  );
  showText.addEventListener('change', () => dialog.classList.toggle('show-text', showText.checked), listen);
  for (const input of viewInputs) {
    input.addEventListener(
      'change',
      () => {
        getSelection()?.removeAllRanges(); // it would stay on the side now hidden, still to be copied
        setView(input.value === 'original' ? 0 : 1, byPointer);
      },
      listen,
    );
  }
  viewBox.addEventListener('pointerdown', () => (byPointer = true), listen);
  viewBox.addEventListener('keydown', () => (byPointer = false), listen);
  // The window widened and the switch goes: focus on it would fall out of the dialog, and the arrow keys
  // with it.
  matchMedia('(max-width: 640px)').addEventListener(
    'change',
    () => {
      if (viewInputs.includes(document.activeElement as HTMLInputElement)) closeButton.focus();
    },
    listen,
  );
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
  // A mouse says it as it is pressed, where a selection would start. A finger or a pen may be about to
  // scroll, which cancels the pointer: it says it on a tap (a click, which touching the page only to stop
  // it scrolling isn't), or once it has rested, as a long press selects.
  originalBox.addEventListener(
    'pointerdown',
    (event) => {
      if (!imageOnly || event.button !== 0) return;
      const { clientY } = event;
      if (event.pointerType === 'mouse') return showHint(clientY);
      clearTimeout(resting);
      resting = setTimeout(() => showHint(clientY), LONG_PRESS_MS);
    },
    listen,
  );
  originalBox.addEventListener('pointerup', () => clearTimeout(resting), listen);
  originalBox.addEventListener(
    'click',
    (event) => {
      if (imageOnly) showHint(event.clientY);
    },
    listen,
  );
  originalBox.addEventListener('pointercancel', hideHint, listen);
  // A right-click on a page opens the browser's menu only for text already selected, to copy or look
  // it up: on a bare page its items are about the web page, not this one (ADR 43). Safari selects
  // the word under the pointer as it opens; that goes too. Touch is left alone: a long press is how
  // text is selected there.
  let quietMenu = false;
  for (const box of boxes) {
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
  closeButton.addEventListener('click', () => void closeAnimated(dialog), listen);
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
      hideHint();
      stopFinding();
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
      // disabled (a single page), it can't take focus, and the dialog would give it to the first
      // control in it, the find box, opening a phone's keyboard: Close takes it instead.
      setNavigation(at);
      setView(1); // always the result first, whatever was looked at last
      if (registry && highlight) registry.set(HIGHLIGHT, highlight);
      dialog.showModal();
      if (nextButton.disabled) closeButton.focus();
      showPair(at);
      readPages(); // a query kept from before: its pages are found again where reading stopped
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort(); // before closing: that close is not the visitor's
      pairRun?.abort();
      hideHint();
      stopFinding();
      resized.disconnect();
      if (dialog.open) dialog.close();
      dialog.remove();
      for (const url of images.values()) URL.revokeObjectURL(url);
      images.clear();
    },
  };
}
