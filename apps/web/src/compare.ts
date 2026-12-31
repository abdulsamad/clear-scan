// The comparison dialog: one page at a time, as scanned beside the searchable result, each side with its
// text selectable in place (ADR 36, 42, 43). Used after a try (review.ts, where the result is the
// sample's) and after a conversion (main.ts, where it is the whole file's, ADR 44). It works on core's
// PageViews, so it draws a tried page and a converted one the same way. Its find box marks a word on
// both sides of the page shown and finds the other pages that have it (ADR 49). On a phone one side shows
// at a time, the result first, in the same place (ADR 66). Both sides zoom and move as one (ADR 67, 70, 71). The words
// the OCR was unsure of can be marked on the result and stepped through (ADR 68).

import type { DoubtfulWord, PageSize, PageViews } from '@clearscan/core';
import { closeAnimated, openModal } from './dialog';
import { createPull, type Pull } from './pull';
import { logError } from './errors';
import { type Folded, findMatches, fold, type Needle, needle, sameNeedle } from './find';
import { formatTilt, formatTurn, plural } from './format';
import { fitLetters } from './letters';
import { showName } from './name';
import { formatPageRanges } from './sample';
import { type PagePoint, UNREAD_LABEL } from './summary';
import {
  countWords,
  doubtText,
  type FindState,
  findAnnouncement,
  findStatusText,
  matchCountText,
  doubtShare,
  pageStatsText,
} from './wording';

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
  /** The file's name, for the header. */
  name: string;
  /** What to do with the whole file, at the end of the footer: save it, or convert it after a try. */
  actions?: readonly Node[];
  /** After a try of some of the file's pages: goes back to pick others. */
  otherPages?: HTMLButtonElement | undefined;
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
  /** Close it as its own button does, and wait until it has. It can be opened again. */
  close(): Promise<void>;
  /** Close it, stop drawing and reading, remove the dialog and free the page images. */
  dispose(): void;
}

const pixels = (cssWidth: number) => Math.round(cssWidth * Math.min(2, globalThis.devicePixelRatio || 1));

/** A word on a page, and the part of the screen its page can show in. */
interface WordAt {
  rect: DOMRect;
  view: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;
}
const partShows = ({ rect, view }: WordAt) =>
  rect.bottom > view.top && rect.top < view.bottom && rect.right > view.left && rect.left < view.right;
const centreShows = ({ rect, view }: WordAt) => {
  const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
  return x > view.left && x < view.right && y > view.top && y < view.bottom;
};

/** How far an arrow key moves a zoomed page, as browsers scroll for one, in CSS pixels. */
const ARROW_SCROLL = 40;
const ARROWS: Record<string, readonly [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const MAC = /^(Mac|iP)/.test(navigator.platform);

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

/** Zoom, over the size at which a page fits its side: where the buttons and keys stop. A pinch goes between. */
const ZOOMS = [1, 1.5, 2, 3] as const;
const MAX_ZOOM = 3;
/** How long the zoom must rest before the pages are drawn again, sharp, at their new size. */
const SHARPEN_AFTER_MS = 150;
/** Zoom per pixel of a pinch on a trackpad, and the most one event counts for: a mouse wheel's notch is 100+. */
const WHEEL_ZOOM = 0.01;
const MAX_WHEEL_DELTA = 30;
/** A pinch on a trackpad is over once it has sent nothing for this long. */
const PINCH_PAUSE_MS = 200;
/** Pages shown small in the footer, around the one shown: where there is room, and else. How wide they are drawn. */
const THUMBS = 6;
const FEW_THUMBS = 3;
const THUMB_PIXELS = 64;
/** A finger's drag sideways turns the page: from this far, or shorter and this fast (pixels per ms). */
const SWIPE_PX = 56;
const SWIPE_SPEED = 0.4;
/** Not one from the edge of the screen: that is the phone's own, to go back. */
const SWIPE_EDGE = 24;

/** Safari's own event for a pinch on a trackpad, which other browsers send as a wheel with Ctrl. */
interface GestureEvent extends UIEvent {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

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

/** An original without text to select has none to search either. */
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

/** A page image drawn for a zoom, and how many pixels wide it was asked for. */
interface SharpImage {
  readonly url: string;
  readonly width: number;
}

export function createCompare({
  original,
  result,
  steps,
  start = 0,
  name,
  actions = [],
  otherPages,
  unit = 'page',
  onClose,
}: CompareOptions): Compare {
  const tpl = document.getElementById('compare-tpl');
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error('#compare-tpl is missing from index.html');
  const dialog = tpl.content.firstElementChild?.cloneNode(true) as HTMLDialogElement;
  const q = <T extends Element>(selector: string) => dialog.querySelector(selector) as T;
  const title = q<HTMLElement>('.compare-title');
  const startBox = q<HTMLElement>('.compare-start');
  const steppers = q<HTMLElement>('.compare-steps');
  const pageInput = q<HTMLInputElement>('.compare-goto-input');
  const pageNote = q<HTMLElement>('.compare-goto-note');
  const thumbsBox = q<HTMLElement>('.compare-thumbs');
  const stats = q<HTMLElement>('.compare-stats');
  const selected = q<HTMLElement>('.compare-selected');
  const copySelected = q<HTMLButtonElement>('.compare-copy');
  const zoomLevel = q<HTMLElement>('.compare-zoom-level');
  const showBoxes = q<HTMLInputElement>('.show-boxes');
  const score = q<HTMLElement>('.compare-score');
  const scoreLabel = q<HTMLElement>('.compare-score-text');
  const scoreDoubts = q<HTMLButtonElement>('.compare-score-doubts');
  const pagesBox = q<HTMLElement>('.compare-pages');
  const [originalPane, resultPane] = dialog.querySelectorAll<HTMLElement>('.compare-pane');
  const [originalImage, resultImage] = dialog.querySelectorAll<HTMLImageElement>('.compare-image');
  const [originalBox, resultBox] = dialog.querySelectorAll<HTMLElement>('.compare-page');
  const [originalWindow, resultWindow] = dialog.querySelectorAll<HTMLElement>('.compare-window');
  const [originalText, resultText] = dialog.querySelectorAll<HTMLElement>('.textLayer');
  const [originalDoubts, resultDoubts] = dialog.querySelectorAll<HTMLElement>('.compare-doubts');
  const [originalCount, resultCount] = dialog.querySelectorAll<HTMLElement>('.compare-count');
  const hint = q<HTMLElement>('.compare-hint');
  const showText = q<HTMLInputElement>('.show-text');
  const stage = q<HTMLElement>('.compare-stage');
  const zoomOut = q<HTMLButtonElement>('.compare-zoom-out');
  const zoomFit = q<HTMLButtonElement>('.compare-zoom-fit');
  const zoomIn = q<HTMLButtonElement>('.compare-zoom-in');
  const doubtBox = q<HTMLElement>('.compare-doubt');
  const showDoubts = q<HTMLInputElement>('.show-doubts');
  const doubtPrev = q<HTMLButtonElement>('.compare-doubt-prev');
  const doubtNext = q<HTMLButtonElement>('.compare-doubt-next');
  const doubtStatus = q<HTMLElement>('.compare-doubt-status');
  const prevButton = q<HTMLButtonElement>('.compare-prev');
  const nextButton = q<HTMLButtonElement>('.compare-next');
  const closeButton = q<HTMLButtonElement>('.compare-close');
  const viewBox = q<HTMLElement>('.compare-view');
  const viewInputs = [...viewBox.querySelectorAll('input')];
  const viewLabels = (['original', 'result'] as const).map((value) =>
    q<HTMLElement>(`.compare-view [value='${value}'] + span`),
  );
  const pairBox = q<HTMLElement>('.compare-pair');
  const floatBox = q<HTMLElement>('.compare-float');
  const findOpen = q<HTMLButtonElement>('.compare-find-open');
  const findBox = q<HTMLElement>('.compare-find');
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
    !originalWindow ||
    !resultWindow ||
    !originalText ||
    !resultText ||
    !originalDoubts ||
    !resultDoubts ||
    !originalCount ||
    !resultCount
  )
    throw new Error('compare-tpl is incomplete');
  const panes = [originalPane, resultPane] as const;
  const boxes = [originalBox, resultBox] as const;
  const windows = [originalWindow, resultWindow] as const;
  const pageImages = [originalImage, resultImage] as const;
  const textLayers = [originalText, resultText] as const;
  const counts = [originalCount, resultCount] as const;
  title.id = `compare-${++compares}-title`;
  dialog.setAttribute('aria-labelledby', title.id);
  for (const input of viewInputs) input.name = `compare-${compares}-view`;
  // Small screens have some of it elsewhere (components.css has the same widths). Moved, not only shown
  // elsewhere, so the Tab key follows what is seen.
  const bar = q<HTMLElement>('.compare-bar');
  const info = q<HTMLElement>('.compare-info');
  const end = q<HTMLElement>('.compare-end');
  const zoomBox = q<HTMLElement>('.compare-zoom');
  const options = q<HTMLElement>('.compare-options');
  const doubtStep = q<HTMLElement>('.compare-doubt-step');
  const actionsBox = q<HTMLElement>('.compare-actions');
  const more = q<HTMLElement>('.compare-more');
  const moreTip = q<HTMLElement>('.compare-tip');
  const moreOpen = q<HTMLButtonElement>('.compare-more-open');
  const nameBox = q<HTMLElement>('.compare-name');
  moreOpen.popoverTargetElement = more;
  const moreDone = q<HTMLButtonElement>('.compare-more-done');
  moreDone.popoverTargetElement = more;
  moreDone.popoverTargetAction = 'hide';
  /** A phone, upright or on its side. */
  const phone = matchMedia('(max-width: 640px), (max-height: 500px)');
  /** That, or a tablet held upright. */
  const compact = matchMedia('(max-width: 1023px), (max-height: 500px)');
  /** On a phone: the box floats over the page, and comes out of its button and goes back into it. */
  const showFind = (open: boolean, animate = false) => {
    const [button, over] = [findOpen.getBoundingClientRect(), bar.getBoundingClientRect()];
    const x = button.left + button.width / 2 - over.left - findBox.offsetLeft;
    const y = button.top + button.height / 2 - over.top - findBox.offsetTop;
    findBox.style.transformOrigin = `${x}px ${y}px`;
    findBox.toggleAttribute('data-instant', !animate);
    dialog.classList.toggle('finding', open);
    findOpen.setAttribute('aria-expanded', String(open));
    nameClose();
  };
  /** On a phone, with the find box over the page: Close, Esc and Back put that away first. */
  const findOver = () => phone.matches && dialog.classList.contains('finding');
  const nameClose = () => {
    closeButton.ariaLabel = findOver() ? 'Close search' : null;
  };
  // On a phone, beside the way to other pages.
  const triedRow = document.createElement('p');
  triedRow.className = 'compare-tried';
  const triedCount = document.createElement('span');
  triedCount.textContent = `${steps.length.toLocaleString()} of ${plural(original.pageCount, 'page')} tried`;
  triedRow.append(triedCount);
  const place = () => {
    more.hidePopover?.(); // missing in older browsers, where it is no sheet or menu (components.css)
    nameClose();
    const wide = !compact.matches;
    // There an icon, with its name as a tooltip (components.css).
    zoomFit.title = wide ? '' : 'Fit the width (0)';
    if (wide) {
      moreOpen.removeAttribute('aria-label'); // it has a name to read there
      nameBox.parentElement?.after(findBox, moreOpen, closeButton);
      q('.compare-pane.result figcaption').after(score); // beside the file's name it looked like the file's
      moreTip.before(options);
      more.append(stats);
      floatBox.append(doubtStep);
      zoomBox.append(zoomFit);
      startBox.prepend(steppers);
      startBox.after(zoomBox);
      end.append(actionsBox);
      if (otherPages) actionsBox.prepend(otherPages);
      return;
    }
    moreOpen.ariaLabel = 'View options';
    nameBox.parentElement?.after(findOpen, closeButton);
    end.prepend(moreOpen);
    startBox.after(steppers);
    bar.prepend(findBox);
    if (phone.matches) {
      if (otherPages) triedRow.append(otherPages);
      end.append(actionsBox);
      viewBox.after(bar);
      stats.remove(); // its doubtful words are in the score there
      info.prepend(score);
      if (otherPages) info.append(triedRow);
      floatBox.append(doubtStep, zoomFit);
      moreTip.before(options, zoomBox);
      // In use: a tablet's keyboard can leave a window as low as a phone's on its side.
      if (findInput.value || document.activeElement === findInput) showFind(true);
      return;
    }
    triedRow.remove();
    if (otherPages) actionsBox.prepend(otherPages);
    closeButton.before(actionsBox);
    closeButton.after(options);
    end.prepend(zoomBox);
    viewBox.before(bar);
    bar.prepend(score);
    bar.append(stats);
    doubtBox.append(doubtStep);
    zoomBox.append(zoomFit);
  };
  place();
  showName(nameBox, name);
  actionsBox.append(...actions);
  const pageCount = original.pageCount.toLocaleString();
  q<HTMLElement>('.compare-goto-total').textContent = `of ${pageCount}`;
  pageInput.ariaLabel = `Go to page, 1 to ${pageCount}`;
  steppers.style.setProperty('--digits', String(String(original.pageCount).length));
  pageInput.disabled = original.pageCount < 2;

  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };
  for (const query of [phone, compact]) query.addEventListener('change', place, listen);
  // Under its button, on a wide screen (components.css). It is over everything, so it can't be placed from there.
  const placeMore = () => {
    const button = moreOpen.getBoundingClientRect();
    more.style.setProperty('--top', `${button.bottom + 8}px`);
    more.style.setProperty('--right', `${document.documentElement.clientWidth - button.right}px`);
  };
  more.addEventListener('beforetoggle', placeMore, listen);
  addEventListener('resize', placeMore, listen);
  q<HTMLElement>('.compare-key').textContent = MAC ? '\u2318F' : 'Ctrl F';
  let disposed = false;

  let at = Math.min(Math.max(0, start), Math.max(0, steps.length - 1));
  let pairRun: AbortController | null = null;
  /** Settles once the pair on screen is drawn and its text laid out: reading other pages waits for it. */
  let pairSettled: Promise<unknown> = Promise.resolve();
  /** Object URLs of the page images drawn so far: `o<page>` the original's, `r<page>` the result's. */
  const images = new Map<string, string>();
  /** Each side's page width in points, as shown: its text is scaled from it. */
  const pageWidths = new Map<Side, number>();
  const scaleText = () => {
    // The scale at zoom 1; the CSS multiplies it by the zoom, so a zoom lays the text out only once.
    for (const [side, width] of pageWidths)
      boxes[side].style.setProperty('--fit-scale', String(windows[side].clientWidth / width));
  };
  const resized = new ResizeObserver(() => {
    scaleText();
    pan();
  });
  for (const frame of windows) resized.observe(frame);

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
  /** The part of the screen a side's page can show in: its window, or on a phone the whole scroller. */
  const viewOf = (side: Side) => {
    const view = pagesBox.getBoundingClientRect();
    if (oneSide()) return view;
    const frame = windows[side].getBoundingClientRect();
    return {
      top: view.top,
      bottom: view.bottom,
      left: Math.max(view.left, frame.left),
      right: Math.min(view.right, frame.right),
    };
  };
  /** Say it at the height of the pointer, kept inside the part of the page on screen. */
  const showHint = (clientY: number) => {
    clearTimeout(resting);
    clearTimeout(hinting);
    settle();
    const page = originalBox.getBoundingClientRect();
    const view = viewOf(0);
    const room = hint.offsetHeight / 2 + 8;
    const lowest = Math.min(page.bottom, view.bottom) - room;
    const y = Math.max(Math.max(page.top, view.top) + room, Math.min(clientY, lowest));
    hint.style.top = `${y - page.top}px`;
    hint.style.left = `${(Math.max(page.left, view.left) + Math.min(page.right, view.right)) / 2 - page.left}px`;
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

  // --- Zoom (ADR 67) ----------------------------------------------------------------------------
  // One zoom and one scroll position for both sides. A pinch follows the fingers; a step (a button, a key,
  // a notch of a mouse wheel) glides, so the eye keeps the spot it was on (ADR 70).

  let zoom = 1;
  /**
   * The page shown drawn again for the zoom, over the fitted image it came with. Only for that page:
   * these are large, and a page returned to shows its fitted image until it is drawn again.
   */
  const sharp: [SharpImage | null, SharpImage | null] = [null, null];
  let sharpening: ReturnType<typeof setTimeout> | undefined;
  let sharpRun: AbortController | null = null;

  /** Side by side, move both pages in their windows as far as the scroller is; on a phone it moves them. */
  const pan = () => {
    const by = oneSide() || !pagesBox.scrollLeft ? '' : `${-pagesBox.scrollLeft}px`;
    for (const box of boxes) box.style.translate = by;
  };

  const stopSharpening = () => {
    clearTimeout(sharpening);
    sharpRun?.abort();
    sharpRun = null;
  };
  const dropSharp = () => {
    stopSharpening();
    for (const side of SIDES) {
      const image = sharp[side];
      if (image) URL.revokeObjectURL(image.url);
      sharp[side] = null;
    }
  };
  /** Once the zoom rests and the page is drawn, draw it again at the size it now shows at. */
  const sharpen = () => {
    stopSharpening();
    if (zoom === 1) return;
    const run = new AbortController();
    sharpRun = run;
    const { signal } = run;
    const draw = async (side: Side) => {
      const step = steps[at];
      const width = pixels(boxes[side].clientWidth);
      if (!step || (sharp[side]?.width ?? 0) >= width) return;
      const blob = await (side === 0
        ? original.renderPage(step.original, width, signal)
        : result.renderPage(step.result, width, signal));
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      // Decoded before it is shown, so the page never blinks as one image takes the other's place.
      const decoded = new Image();
      decoded.src = url;
      await decoded.decode().catch(() => {});
      if (signal.aborted) return URL.revokeObjectURL(url);
      const before = sharp[side];
      pageImages[side].src = url;
      sharp[side] = { url, width };
      if (before) URL.revokeObjectURL(before.url);
    };
    sharpening = setTimeout(async () => {
      await pairSettled;
      // Drawing takes the time of several frames: not while the pages move.
      await Promise.allSettled(gliding.map((glide) => glide.finished));
      if (signal.aborted) return;
      // The side on screen first: pages are drawn one at a time.
      const sides = sideShows(1) ? ([1, 0] as const) : ([0, 1] as const);
      for (const side of sides) {
        if (signal.aborted) return;
        await draw(side).catch(() => {}); // moved on, or not drawable: the fitted image stays
      }
    }, SHARPEN_AFTER_MS);
  };

  /** The glide under way, one a side. */
  let gliding: Animation[] = [];
  /** End it: what is measured next has to be where the pages are, not where they still show. */
  const settle = () => {
    for (const glide of gliding) glide.cancel();
    gliding = [];
  };
  /** The tokens' motion, for what is animated from here. */
  const motion = () => {
    const style = getComputedStyle(dialog);
    const duration = style.getPropertyValue('--dur-base').trim();
    return {
      // The build writes 240ms as .24s.
      duration: parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000) || 0,
      easing: style.getPropertyValue('--ease-out').trim() || 'ease-out',
    };
  };
  /**
   * `change` the zoom, and glide to it from what shows now, which may be halfway through the last glide. The
   * pages have their new size and place from the start and only a transform moves: laying the text out again
   * for every frame would be too slow.
   */
  const glideThrough = (change: () => void) => {
    const before = boxes.map((box) => box.getBoundingClientRect());
    settle();
    change();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timing = motion();
    gliding = SIDES.map((side) => {
      const [from, to] = [before[side] as DOMRect, boxes[side].getBoundingClientRect()];
      const start = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
      return boxes[side].animate([{ transform: start }, { transform: 'translate(0, 0) scale(1)' }], timing);
    });
  };

  /** A spot on a page, and where on screen it is: what stays under the pointer while the zoom changes. */
  const grabAt = (clientX: number, clientY: number) => {
    settle();
    const side: Side = oneSide()
      ? sideShows(1)
        ? 1
        : 0
      : clientX < resultWindow.getBoundingClientRect().left
        ? 0
        : 1;
    const page = boxes[side].getBoundingClientRect();
    const x = Math.min(Math.max(clientX, page.left), page.right);
    const y = Math.min(Math.max(clientY, page.top), page.bottom);
    return { side, x, y, across: (x - page.left) / page.width, down: (y - page.top) / page.height };
  };
  /** The middle of what is on screen, for the buttons and keys. */
  const grabMiddle = () => {
    const view = viewOf(oneSide() || sideShows(1) ? 1 : 0);
    return grabAt((view.left + view.right) / 2, (view.top + view.bottom) / 2);
  };

  /** Zoom to `to`, with the spot grabbed at (x, y): where it was, unless the fingers have moved. */
  const setZoom = (to: number, grab: ReturnType<typeof grabAt>, x = grab.x, y = grab.y) => {
    hideHint();
    hideSelected();
    zoom = Math.min(Math.max(1, to), MAX_ZOOM);
    stage.style.setProperty('--zoom', String(zoom));
    zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
    for (const button of [zoomOut, zoomFit]) button.setAttribute('aria-disabled', String(zoom === 1));
    zoomIn.setAttribute('aria-disabled', String(zoom === MAX_ZOOM));
    // But for a tablet, Fit width goes once the page fits.
    if (zoom === 1 && document.activeElement === zoomFit && (phone.matches || !compact.matches))
      (!phone.matches ? zoomIn : nextButton.disabled ? closeButton : nextButton).focus({
        preventScroll: true,
      });
    pan(); // the scroller may have had to move back as the pages shrank
    const page = boxes[grab.side].getBoundingClientRect();
    pagesBox.scrollBy({
      left: page.left + grab.across * page.width - x,
      top: page.top + grab.down * page.height - y,
      behavior: 'instant',
    });
    pan();
    sharpen();
  };
  /**
   * The word being checked, if it is on screen: the doubtful one looked at or, of the matches, the one nearest
   * the middle; of the two, what was used last. Where it is, and how to scroll it wholly into view.
   */
  const wordShown = (): { at: () => WordAt; show: () => void } | null => {
    const ring = resultDoubts.querySelector('.doubt-ring');
    const doubtful = ring && {
      at: () => ({ rect: ring.getBoundingClientRect(), view: viewOf(1) }),
      show: showDoubt,
    };
    const fromMiddle = ({ rect, view }: WordAt) =>
      Math.hypot(
        rect.left + rect.right - view.left - view.right,
        rect.top + rect.bottom - view.top - view.bottom,
      );
    const [nearest] = matchesHere()
      .filter(centreShows)
      .sort((a, b) => fromMiddle(a) - fromMiddle(b));
    const atMatch = nearest && (() => matchAt(nearest.range, nearest.side));
    const match = atMatch && {
      at: atMatch,
      show: () => bringIntoView(atMatch().rect, atMatch().view),
    };
    if (match && !findQuiet) return match;
    return doubtful && centreShows(doubtful.at()) ? doubtful : (match ?? null);
  };
  /**
   * From a button or a key: the next stop, or back to fitting; read out, as focus stays where it is. Around
   * the word being checked, which stays in view, or the middle (ADR 71).
   */
  const stepZoom = (direction: -1 | 0 | 1) => {
    const to =
      direction === 0
        ? 1
        : direction > 0
          ? (ZOOMS.find((z) => z > zoom) ?? MAX_ZOOM)
          : (ZOOMS.findLast((z) => z < zoom) ?? 1);
    if (to !== zoom)
      glideThrough(() => {
        const word = wordShown();
        if (!word) return setZoom(to, grabMiddle());
        const { rect } = word.at();
        setZoom(to, grabAt(rect.left + rect.width / 2, rect.top + rect.height / 2));
        word.show(); // near an edge it may have grown past it
      });
    sayNow(zoom === 1 ? 'Fits the width' : `Zoom ${zoomLevel.textContent}`);
  };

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
  /** Once the page moved to is laid out, bring into view what it was moved to for. */
  let reveal: (() => void) | null = null;
  let frame = 0;
  /** What the find box had the live region say, once said; and what waits to be said once typing pauses. */
  let spoken = '';
  let pending = '';
  let speaking: ReturnType<typeof setTimeout> | undefined;
  /** A doubtful word was read out last: the find box says no more over it until it is used again. */
  let findQuiet = false;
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
      if (spoken) spoken = announcer.textContent = '';
      return;
    }
    if (text === spoken) return;
    pending = text;
    speaking = setTimeout(() => {
      pending = '';
      spoken = announcer.textContent = text;
    }, ANNOUNCE_AFTER_MS);
  };
  /** At once, over whatever the find box said last: a press asks for it, unlike a key typed there. */
  const sayNow = (text: string) => {
    clearTimeout(speaking);
    spoken = pending = '';
    announcer.textContent = text;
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
      // On a phone the switch says it for both sides.
      (viewLabels[side] as HTMLElement).dataset.count =
        typeof n === 'number' ? ` (${n.toLocaleString()})` : '';
      return text || null;
    });
    const { state, previous, next } = findState();
    found.textContent = query ? findStatusText(state, phone.matches || !compact.matches) : '';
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
    if (findQuiet) return;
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

  /** How much of the foot of the page is under what floats over it. */
  const covered = () => {
    const tops = [...floatBox.children].map((el) => el.getBoundingClientRect()).filter((box) => box.height);
    if (!tops.length) return 0;
    return pagesBox.getBoundingClientRect().bottom - Math.min(...tops.map((box) => box.top));
  };
  /** And how much of the top is under the find box, on a phone. */
  const underFind = () =>
    phone.matches && dialog.classList.contains('finding') ? findBox.offsetTop + findBox.offsetHeight + 8 : 0;
  /**
   * Scroll the pages, if `rect` isn't all in `view`, for it to start a third of the way in or, if its end
   * would be out of view then, as far in as it can.
   */
  const bringIntoView = (rect: DOMRect, view: ReturnType<typeof viewOf>) => {
    const by = (start: number, end: number, from: number, to: number) => {
      if (start >= from && end <= to) return 0;
      const room = Math.max(0, to - from - (end - start));
      return start - from - Math.min((to - from) / 3, room);
    };
    pagesBox.scrollBy({
      top: by(rect.top, rect.bottom, view.top + underFind(), view.bottom - covered()),
      left: zoom === 1 ? 0 : by(rect.left, rect.right, view.left, view.right),
      behavior: 'instant',
    });
    pan();
  };

  const matchAt = (range: Range, side: Side) => ({
    side,
    range,
    rect: range.getBoundingClientRect(),
    view: viewOf(side),
  });
  /** The matches on the page shown, on the sides that show. */
  const matchesHere = () =>
    SIDES.filter(sideShows)
      .flatMap((side) => [...ranges[side]].map((range) => matchAt(range, side)))
      .filter(({ rect }) => rect.width || rect.height);
  /**
   * Scroll the pages so the first match shows (with `ifNoneShows`, only if none does yet). At once,
   * with no smooth scrolling: finding is a keyboard action, repeated often (ADR 39).
   */
  const showFirstMatch = (ifNoneShows: boolean) => {
    settle();
    const matches = matchesHere();
    if (!matches.length || (ifNoneShows && matches.some(partShows))) return;
    const first = matches.reduce((top, match) => (match.rect.top < top.rect.top ? match : top));
    bringIntoView(first.rect, first.view);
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
    findQuiet = false;
    hits = new Map();
    rebuild();
    update();
    if (!query) return stopReading();
    readPages();
    showSideWithMatch();
    // As a browser's find does while typing: if no match on this page shows, the first comes into view.
    showFirstMatch(true);
  };

  // --- Doubtful words (ADR 68) -----------------------------------------------------------------
  // Marked where they are on the page, not in its text layer: the layer's words come in another order
  // (right-to-left ones), and the original may have no text at all.

  const doubts = steps.flatMap(({ point }, step) => (point?.doubtful ?? []).map((word) => ({ step, word })));
  doubtBox.hidden = !doubts.length;
  // As wide as its longest text, so the buttons beside it stay under the pointer.
  doubtStatus.style.minWidth = `${doubtText(doubts.length - 1, doubts.length).length}ch`;
  /** The one being looked at, on the page shown: an index into `doubts`. */
  let doubt: number | null = null;

  /** The doubtful word to go to from here: beside the one looked at, else the nearest from the page shown. */
  const doubtBeside = (direction: -1 | 1): number | null => {
    const k =
      doubt !== null
        ? doubt + direction
        : direction > 0
          ? doubts.findIndex(({ step }) => step >= at)
          : doubts.findLastIndex(({ step }) => step < at);
    return doubts[k] ? k : null;
  };

  /** Only while asked for: a poor page has a hundred, in the way of whoever just looks at the result. */
  const markDoubts = () => {
    const on = showDoubts.checked;
    if (!on) doubt = null;
    scoreDoubts.ariaPressed = String(on);
    doubtPrev.hidden = doubtNext.hidden = doubtStatus.hidden = !on;
    const { skew = 0, rotation = 0, doubtful = [] } = (on && steps[at]?.point) || {};
    const boxOver = ({ x, y, width, height }: DoubtfulWord, className: string) => {
      const box = document.createElement('span');
      box.className = className;
      const [left, top, wide, high] = [x, y, width, height].map((share) => `${share * 100}%`);
      Object.assign(box.style, { left, top, width: wide, height: high, rotate: `${-skew}deg` });
      return box;
    };
    resultDoubts.dataset.rotation = String(rotation);
    resultDoubts.replaceChildren(...doubtful.map((word) => boxOver(word, 'doubt-mark')));
    originalDoubts.replaceChildren();
    const word = doubt === null ? undefined : doubts[doubt]?.word;
    if (word) {
      for (const layer of [originalDoubts, resultDoubts]) layer.append(boxOver(word, 'doubt-ring'));
      // What was read, which the page can't show: its text is the scan's. Towards the middle of the
      // page from the word, where there is room for it however short the page is.
      const label = document.createElement('span');
      label.className = 'doubt-read';
      const read = document.createElement('bdi');
      read.textContent = word.text;
      label.append('Read as ', read, ` - ${Math.round(word.confidence)}% confidence`);
      if (word.x + word.width / 2 < 0.5) label.style.left = `${Math.max(0, word.x) * 100}%`;
      else label.style.right = `${Math.max(0, 1 - word.x - word.width) * 100}%`;
      if (word.y + word.height / 2 < 0.5) label.style.top = `${(word.y + word.height) * 100}%`;
      else label.style.bottom = `${(1 - word.y) * 100}%`;
      resultDoubts.append(label);
    }
    doubtStatus.textContent = doubtText(doubt, doubts.length);
    doubtPrev.setAttribute('aria-disabled', String(doubtBeside(-1) === null));
    doubtNext.setAttribute('aria-disabled', String(doubtBeside(1) === null));
  };

  /** Scroll the doubtful word looked at into view, with what was read where that shows. */
  const showDoubt = () => {
    const [ring, label] = [...resultDoubts.children].slice(-2);
    if (doubt === null || !ring || !label) return;
    settle();
    const [a, b] = [ring, sideShows(1) ? label : ring].map((el) => el.getBoundingClientRect()) as [
      DOMRect,
      DOMRect,
    ];
    const [left, top] = [Math.min(a.left, b.left), Math.min(a.top, b.top)];
    const [right, bottom] = [Math.max(a.right, b.right), Math.max(a.bottom, b.bottom)];
    bringIntoView(new DOMRect(left, top, right - left, bottom - top), viewOf(1));
  };

  /** Look at the doubtful word before or after, on its own page: at once, as finding is (ADR 39). */
  const goToDoubt = (direction: -1 | 1, fade: boolean) => {
    const k = doubtBeside(direction);
    const to = k === null ? undefined : doubts[k];
    if (!to) return;
    if (oneSide() && !sideShows(1)) {
      getSelection()?.removeAllRanges(); // as when the switch hides the original
      setView(1);
    }
    const moved = to.step !== at;
    if (moved) showPair(to.step, fade);
    doubt = k;
    markDoubts();
    if (!moved) showDoubt();
    reveal = showDoubt; // again if the page is still being laid out, and in place of a match to show
    findQuiet = true;
    sayNow(
      `${title.textContent}, doubtful word ${doubtText(doubt, doubts.length)}, read as ${to.word.text}, ${Math.round(to.word.confidence)}% confidence`,
    );
  };

  // --- Pages -----------------------------------------------------------------------------------

  /**
   * Show `img` the page `draw` makes, drawn once and kept until the comparison is let go of. A page
   * drawn before replaces the one shown at once; otherwise the box shows a placeholder until the page
   * is drawn, and then fades in (components.css). Settles when the page shows (or won't).
   */
  const drawInto = (
    img: HTMLImageElement,
    key: string,
    draw: () => Promise<Blob>,
    run: AbortController,
  ): Promise<void> => {
    const cached = images.get(key);
    const box = img.parentElement as HTMLElement;
    box.toggleAttribute('data-drawing', !cached);
    if (cached) {
      img.src = cached;
      return Promise.resolve();
    }
    img.removeAttribute('src');
    return draw()
      .then(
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
      )
      .finally(() => {
        if (pairRun === run) box.removeAttribute('data-drawing');
      });
  };

  /** A click with a pointer behind it: from the keyboard, pages change at once (ADR 39). */
  const pressed = (event: MouseEvent) => event.detail > 0;
  /** What was on screen before the page changed, fading out over the page that is there now. */
  let leaving: HTMLCanvasElement | null = null;
  /**
   * Keep a picture of the pages as they show, to fade out over the next ones. Drawn, not cloned: the images
   * move on to the next page, and it stays put however that one is scrolled or shaped.
   */
  const fadeFromHere = () => {
    const [view, frame] = [pagesBox.getBoundingClientRect(), dialog.getBoundingClientRect()];
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context || !view.width || !view.height) return;
    canvas.className = 'compare-leaving';
    canvas.ariaHidden = 'true';
    [canvas.width, canvas.height] = [pixels(view.width), pixels(view.height)];
    Object.assign(canvas.style, {
      left: `${view.left - frame.left - dialog.clientLeft}px`,
      top: `${view.top - frame.top - dialog.clientTop}px`,
      width: `${view.width}px`,
      height: `${view.height}px`,
    });
    context.scale(canvas.width / view.width, canvas.height / view.height);
    context.translate(-view.left, -view.top);
    for (const side of SIDES.filter(sideShows)) {
      const image = pageImages[side];
      if (!image.hasAttribute('src') || !image.naturalWidth) continue;
      const [part, page] = [viewOf(side), image.getBoundingClientRect()];
      context.save();
      context.beginPath();
      context.rect(part.left, part.top, part.right - part.left, part.bottom - part.top);
      context.clip();
      context.globalAlpha = Number(getComputedStyle(image).opacity); // still arriving, or behind "Show text"
      context.drawImage(image, page.left, page.top, page.width, page.height);
      context.restore();
    }
    if (leaving) {
      // Pressed again during a fade: go on from what shows.
      context.globalAlpha = Number(getComputedStyle(leaving).opacity);
      context.drawImage(leaving, view.left, view.top, view.width, view.height);
      leaving.remove();
    }
    leaving = canvas;
    dialog.append(canvas);
    canvas.animate([{ opacity: 1 }, { opacity: 0 }], { ...motion(), fill: 'forwards' }).onfinish = () => {
      canvas.remove();
      if (leaving === canvas) leaving = null;
    };
  };

  const setNavigation = (k: number) => {
    prevButton.disabled = k === 0;
    nextButton.disabled = k === steps.length - 1;
  };

  let noting: ReturnType<typeof setTimeout> | undefined;
  const hidePageNote = () => {
    clearTimeout(noting);
    pageNote.classList.remove('shown');
  };
  /** Go to the page typed, or say why not: after a try, or a check, only some can be shown. */
  const goToTyped = () => {
    const typed = pageInput.value.trim();
    pageInput.value = String((steps[at]?.original ?? 0) + 1);
    if (!/^\d+$/.test(typed)) return;
    const page = Number(typed);
    const k = steps.findIndex((step) => step.original === page - 1);
    if (k >= 0) return k === at ? hidePageNote() : showPair(k, true);
    let text = `This file has pages 1 to ${pageCount}.`;
    if (page >= 1 && page <= original.pageCount) {
      const tried = unit === 'tried page';
      const pages = formatPageRanges(steps.map((step) => step.original));
      text = `Page ${page.toLocaleString()} ${tried ? "wasn't tried" : "isn't one of the pages to check"}.`;
      if (pages.length <= 24) text += ` ${tried ? 'Tried' : 'To check'}: ${pages}.`;
    }
    pageNote.textContent = text;
    pageNote.classList.add('shown');
    sayNow(text);
    clearTimeout(noting);
    noting = setTimeout(hidePageNote, HINT_MS);
  };

  const showPair = (k: number, fade = false) => {
    const step = steps[k];
    if (!step) return;
    if (fade && k !== at) fadeFromHere();
    const { original: index, result: resultIndex, point } = step;
    at = k;
    pairRun?.abort(); // the pages not drawn yet for the previous pair
    dropSharp();
    settle();
    const run = new AbortController();
    pairRun = run;
    reveal = null;
    doubt = null;
    findQuiet = false;
    imageOnly = false;
    hideHint();

    hideSelected();
    pageInput.value = String(index + 1);
    hidePageNote();
    markThumbs();
    stats.textContent = '';
    const number = (index + 1).toLocaleString();
    title.textContent = `Page ${number}`;
    score.title = scoreLabel.textContent = point ? scoreText(point) : ''; // cut short where there is no room
    const unsure = point?.doubtful.length ?? 0;
    if (!unsure && document.activeElement === scoreDoubts) dialog.focus({ preventScroll: true });
    scoreDoubts.hidden = !unsure;
    const noun = document.createElement('span'); // left out where there is little room
    noun.textContent = unsure === 1 ? ' word' : ' words';
    const share = document.createElement('small'); // on a phone, once the page's words are counted
    scoreDoubts.replaceChildren(`${unsure.toLocaleString()} doubtful`, noun, share);
    score.classList.toggle('low', point?.kind === 'low' || point?.kind === 'failed');
    score.classList.toggle('good', point?.kind === 'read');
    originalImage.alt = `Page ${number} as scanned`;
    // Keyboard focus stays on Previous/Next until the end, then moves to the other one.
    const focused = document.activeElement;
    setNavigation(k);
    if (focused === prevButton && prevButton.disabled) nextButton.focus();
    if (focused === nextButton && nextButton.disabled) prevButton.focus();

    pagesBox.scrollTop = 0; // another page starts at its top, as in a PDF reader; the zoom stays
    for (const layer of textLayers) layer.classList.remove('selecting');
    // The previous page's highlights go at once; this page's counts show from its text if read already.
    shown[0] = shown[1] = null;
    rebuild();
    update();
    markDoubts();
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
    const placeText = async (side: Side, placing: Promise<PageSize>, drawing: Promise<unknown>) => {
      const [pane, box, layer] = [panes[side], boxes[side], textLayers[side]];
      let hasText: boolean | null = null;
      try {
        const { width, height } = await placing;
        if (run.signal.aborted) return null;
        box.style.aspectRatio = `${width} / ${height}`;
        pageWidths.set(side, width);
        scaleText();
        if (layer.textContent?.trim()) {
          // Searched from here on, so zooming keeps a match in view (ADR 71) though its page is still being drawn.
          shown[side] = readLayer(layer);
          rebuild();
          update();
          const image = pageImages[side];
          await drawing;
          const drawn = await image.decode().then(
            () => true,
            () => false,
          );
          if (run.signal.aborted) return null;
          fitLetters(layer, { width, height }, drawn ? image : null);
        }
        // pdf.js gives the space between two words a run of its own: nothing to draw a box around.
        for (const run of layer.querySelectorAll('span:not(.markedContent)'))
          run.classList.toggle('blank', !run.textContent?.trim());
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
    const width = pixels(resultWindow.clientWidth || 480);
    const drawings = [
      drawInto(originalImage, `o${index}`, () => original.renderPage(index, width, run.signal), run),
      drawInto(resultImage, `r${resultIndex}`, () => result.renderPage(resultIndex, width, run.signal), run),
    ] as const;
    const texts = [
      placeText(1, result.renderTextLayer(resultIndex, resultText, run.signal), drawings[1]).then(
        (hasText) => {
          if (!run.signal.aborted && hasText) {
            const words = countWords(shown[1]?.raw ?? '');
            stats.textContent = pageStatsText(words, unsure);
            if (unsure) share.textContent = ` (${doubtShare(words, unsure)})`;
          }
          return hasText;
        },
      ),
      // The original as selectable as the file itself is (ADR 42). Trying to select on a page
      // with no text shows a hint.
      placeText(0, original.renderTextLayer(index, originalText, run.signal), drawings[0]).then((hasText) => {
        if (!run.signal.aborted) imageOnly = hasText === false;
        return hasText;
      }),
    ];
    pairSettled = Promise.allSettled([...texts, ...drawings]);
    sharpen();
    void drawThumbs(run);
    void Promise.all(texts).then(() => {
      if (pairRun !== run) return;
      reveal?.();
      reveal = null;
    });
  };

  // --- Pages nearby (ADR 72) ---------------------------------------------------------------------

  /** Buttons reused from page to page, for the steps from `firstThumb` on. */
  const thumbs = steps.slice(0, THUMBS).map((_, slot) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'compare-thumb';
    const image = document.createElement('img');
    image.alt = '';
    const number = document.createElement('span');
    number.className = 'compare-thumb-number';
    button.append(image, number);
    button.addEventListener(
      'click',
      (event) => {
        showPair(firstThumb() + slot, pressed(event));
        thumbs[at - firstThumb()]?.button.focus(); // the page went to another button, or stayed on this one
      },
      listen,
    );
    return { button, image, number };
  });
  if (thumbs.length > 1) thumbsBox.append(...thumbs.map(({ button }) => button));
  thumbsBox.hidden = thumbs.length < 2;
  const roomy = matchMedia('(min-width: 1200px) and (min-height: 501px)');
  const thumbsShown = () => (roomy.matches ? THUMBS : FEW_THUMBS);
  const firstThumb = () =>
    Math.min(Math.max(0, at - (thumbsShown() >> 1)), Math.max(0, steps.length - thumbsShown()));
  const thumbKeys = (k: number) => {
    const index = (steps[k] as CompareStep).original;
    return { index, page: `o${index}`, thumb: `t${index}` };
  };
  /** `drawn`: every one that can be is, so what is still empty stays so. */
  const markThumbs = (drawn = false) => {
    for (const [slot, { button, image, number }] of thumbs.entries()) {
      button.hidden = slot >= thumbsShown();
      if (button.hidden) continue;
      const k = firstThumb() + slot;
      const { index, page, thumb } = thumbKeys(k);
      number.textContent = String(index + 1); // there is no room for a separator
      button.ariaLabel = `Page ${(index + 1).toLocaleString()}`;
      button.toggleAttribute('data-current', k === at);
      if (k === at) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
      const url = images.get(page) ?? images.get(thumb);
      if (url) image.src = url;
      else image.removeAttribute('src');
      button.toggleAttribute('data-drawing', !url && !drawn);
    }
  };
  /** After the page itself is drawn, as pages are drawn one at a time; and only while they are on screen. */
  const drawThumbs = async (run: AbortController) => {
    await pairSettled;
    for (const [slot, { button }] of thumbs.entries()) {
      if (run.signal.aborted || disposed) return;
      if (button.hidden) break;
      markThumbs(); // each as it comes
      const { index, page, thumb } = thumbKeys(firstThumb() + slot);
      if (images.has(page) || images.has(thumb) || !thumbsBox.offsetWidth) continue;
      const blob = await original.renderPage(index, THUMB_PIXELS, run.signal).catch(() => null);
      if (blob && !disposed && !images.has(thumb)) images.set(thumb, URL.createObjectURL(blob));
    }
    if (!run.signal.aborted && !disposed) markThumbs(true);
  };

  roomy.addEventListener(
    'change',
    () => {
      markThumbs();
      if (pairRun) void drawThumbs(pairRun);
    },
    listen,
  );

  // --- Text selected (ADR 72) ----------------------------------------------------------------------

  const hideSelected = () => {
    selected.hidden = true;
  };
  /**
   * The text selected on either page, or null. Read from the range: in Firefox the selection's own string is
   * empty once a text field, such as the find box, has had focus.
   */
  const selection = () => {
    const now = getSelection();
    if (!now?.rangeCount || now.isCollapsed) return null;
    const range = now.getRangeAt(0).cloneRange();
    const layer = textLayers.find((each) => range.intersectsNode(each));
    if (!layer) return null;
    if (!layer.contains(range.startContainer)) range.setStart(layer, 0);
    if (!layer.contains(range.endContainer)) range.setEnd(layer, layer.childNodes.length);
    const part = range.cloneContents();
    for (const br of part.querySelectorAll('br')) br.replaceWith('\n');
    const text = part.textContent?.trim();
    return text ? { text, range } : null;
  };
  /** Above what is selected, or below where there is no room; inside the dialog either way. */
  const showSelected = () => {
    const now = selection();
    if (!now) return hideSelected();
    copySelected.textContent = 'Copy text';
    q<HTMLElement>('.compare-selected-count').textContent =
      `${plural(countWords(now.text), 'word')} selected`;
    selected.hidden = false;
    const [box, view, frame] = [now.range, pagesBox, dialog].map((el) => el.getBoundingClientRect()) as [
      DOMRect,
      DOMRect,
      DOMRect,
    ];
    const [width, height] = [selected.offsetWidth, selected.offsetHeight];
    const above = box.top - height - 8;
    const top = above >= view.top + 4 ? above : Math.min(box.bottom + 8, view.bottom - height - 4);
    const left = Math.min(
      Math.max((box.left + box.right - width) / 2, view.left + 8),
      view.right - width - 8,
    );
    selected.style.translate = `${left - frame.left - dialog.clientLeft}px ${top - frame.top - dialog.clientTop}px`;
  };

  /** Move to the nearest page before or after this one with a match on either side. */
  const goToMatch = (direction: -1 | 1, fade = false) => {
    const { previous, next } = findState();
    const k = direction < 0 ? previous : next;
    if (k === null) return;
    showPair(k, fade);
    reveal = () => {
      showSideWithMatch();
      showFirstMatch(false);
    };
  };

  prevButton.addEventListener('click', (event) => showPair(at - 1, pressed(event)), listen);
  nextButton.addEventListener('click', (event) => showPair(at + 1, pressed(event)), listen);
  for (const [arrow, direction] of [
    [findPrev, -1],
    [findNext, 1],
  ] as const) {
    arrow.addEventListener(
      'click',
      (event) => {
        arrowByKeyboard = !pressed(event);
        goToMatch(direction, pressed(event));
      },
      listen,
    );
  }
  findInput.addEventListener('input', onQuery, listen);
  const closeFind = (animate: boolean) => {
    if (document.activeElement === findInput) findOpen.focus();
    showFind(false, animate);
    findInput.value = ''; // nothing stays marked with no box to say why
    onQuery();
  };
  findOpen.addEventListener(
    'click',
    (event) => {
      if (dialog.classList.contains('finding')) return closeFind(pressed(event));
      showFind(true, pressed(event));
      findInput.focus();
    },
    listen,
  );
  // The whole box is the field to whoever clicks it: past the text, on the status, and on the arrows while
  // there is nothing to find (components.css lets those through).
  const besideField = (event: Event) => !(event.target as Element).closest('input, button');
  findBox.addEventListener('mousedown', (event) => besideField(event) && event.preventDefault(), listen);
  findBox.addEventListener(
    'click',
    (event) => {
      if (!besideField(event)) return;
      findInput.focus();
      findInput.setSelectionRange(findInput.value.length, findInput.value.length);
    },
    listen,
  );
  findInput.addEventListener(
    'keydown',
    (event) => {
      // An input method uses Enter and Esc to pick or drop what is being composed (Safari reports some
      // of those keys as 229 instead).
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.altKey && !event.ctrlKey && !event.metaKey) goToMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape' && phone.matches) {
        // There the box lies over the page: Esc puts it away, as its button does, and never the dialog with it.
        event.preventDefault();
        closeFind(false);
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
      // Their find looks through every page, the browser's only at the one shown. Pressed again, it is the
      // browser's.
      const command = MAC ? event.metaKey : event.ctrlKey;
      if (command && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        if (document.activeElement === findInput) return;
        event.preventDefault();
        more.hidePopover?.();
        if (phone.matches) showFind(true);
        findInput.focus();
        return findInput.select();
      }
      // Typing wins: the arrows move the caret in the find box and the page box.
      if (event.target === findInput || event.target === pageInput) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return; // Ctrl and Cmd with + and - zoom the browser
      const zooms = { '+': 1, '=': 1, '-': -1, '0': 0 } as const;
      if (event.key in zooms) {
        event.preventDefault();
        return stepZoom(zooms[event.key as keyof typeof zooms]);
      }
      if (viewInputs.includes(event.target as HTMLInputElement)) return; // they switch the side there
      if (event.shiftKey) return; // Shift+arrows select text
      const arrow = ARROWS[event.key];
      if (zoom > 1 && arrow) {
        // They move over the page, wider than its window (ADR 71). With focus on it, the browser does that.
        if (event.target === pagesBox) return;
        event.preventDefault();
        const [left, top] = [arrow[0] * ARROW_SCROLL, arrow[1] * ARROW_SCROLL];
        return pagesBox.scrollBy({ left, top, behavior: 'instant' });
      }
      if (event.key === 'ArrowLeft' && !prevButton.disabled) showPair(at - 1);
      else if (event.key === 'ArrowRight' && !nextButton.disabled) showPair(at + 1);
      else return;
      event.preventDefault();
    },
    listen,
  );
  // A phone's number pad may have no Enter: putting it away, or a tap elsewhere, goes to the page as well.
  pageInput.addEventListener('change', goToTyped, listen);
  // Selected, so a page typed takes the place of the one shown.
  for (const type of ['focus', 'click'] as const)
    pageInput.addEventListener(
      type,
      () => {
        if (pageInput.value === String((steps[at]?.original ?? 0) + 1)) pageInput.select();
      },
      listen,
    );
  pageInput.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault(); // Esc gives up the page typed, not the dialog
      if (event.key === 'Escape') pageInput.value = String((steps[at]?.original ?? 0) + 1);
      dialog.focus({ preventScroll: true }); // which puts the keyboard away, and is a change if one was typed
    },
    listen,
  );
  showBoxes.addEventListener(
    'change',
    () => dialog.classList.toggle('show-boxes', showBoxes.checked),
    listen,
  );
  showDoubts.addEventListener('change', markDoubts, listen);
  scoreDoubts.addEventListener('click', () => showDoubts.click(), listen);
  doubtPrev.addEventListener('click', (event) => goToDoubt(-1, pressed(event)), listen);
  doubtNext.addEventListener('click', (event) => goToDoubt(1, pressed(event)), listen);
  showText.addEventListener('change', () => dialog.classList.toggle('show-text', showText.checked), listen);
  pagesBox.addEventListener('scroll', pan, { ...listen, passive: true });
  pagesBox.addEventListener('scroll', hideSelected, { ...listen, passive: true });
  // Once the drag ends. Not for a finger: a phone shows its own menu there, over this one.
  dialog.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType === 'touch' || event.button !== 0) return;
      if (selected.contains(event.target as Node)) return;
      setTimeout(() => !disposed && showSelected()); // a press on selected text drops it only after this
    },
    listen,
  );
  document.addEventListener('selectionchange', () => !selection() && hideSelected(), listen);
  selected.addEventListener('pointerdown', (event) => event.preventDefault(), listen); // it would drop the selection
  copySelected.addEventListener(
    'click',
    async () => {
      const text = selection()?.text;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        copySelected.textContent = 'Copied';
        sayNow('Text copied');
      } catch (error) {
        logError(error);
        copySelected.textContent = "Couldn't copy";
      }
    },
    listen,
  );
  q<HTMLButtonElement>('.compare-search').addEventListener(
    'click',
    () => {
      findInput.value = selection()?.text.replace(/\s+/g, ' ') ?? '';
      hideSelected();
      showFind(true);
      onQuery();
      findInput.focus();
    },
    listen,
  );
  // At a limit a button stays focusable (aria-disabled): focus isn't lost to pressing it once more.
  zoomOut.addEventListener('click', () => stepZoom(-1), listen);
  zoomFit.addEventListener('click', () => stepZoom(0), listen);
  zoomIn.addEventListener('click', () => stepZoom(1), listen);
  /** When a trackpad's pinch last moved: its events come many a second, some as large as a mouse's notch. */
  let pinchedAt = -Infinity;
  // Ctrl with the wheel, which is also how browsers other than Safari report a pinch on a trackpad.
  pagesBox.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * 16;
      const by = Math.min(Math.max(delta, -MAX_WHEEL_DELTA), MAX_WHEEL_DELTA);
      const change = () => setZoom(zoom * Math.exp(-by * WHEEL_ZOOM), grabAt(event.clientX, event.clientY));
      // A notch of a mouse wheel is a step; a trackpad's pinch starts in small parts, and is followed.
      const pinching = Math.abs(delta) < MAX_WHEEL_DELTA || event.timeStamp - pinchedAt < PINCH_PAUSE_MS;
      if (pinching) pinchedAt = event.timeStamp;
      if (pinching) change();
      else glideThrough(change);
    },
    { ...listen, passive: false },
  );
  /** A pinch under way: the spot between the fingers, how far apart they started, and the zoom then. */
  let pinch: { grab: ReturnType<typeof grabAt>; x: number; y: number; apart: number; from: number } | null =
    null;
  const fingers = ({ 0: a, 1: b }: TouchList) =>
    a && b
      ? {
          x: (a.clientX + b.clientX) / 2,
          y: (a.clientY + b.clientY) / 2,
          apart: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        }
      : null;
  /** Upright, a phone shows all this as a sheet: pulled down by its top, or by a page that is at its own top. */
  const upright = matchMedia('(max-width: 640px)');
  const pull = createPull(dialog, () => void closeAnimated(dialog));
  const pullBy = (handle: HTMLElement, sheet: Pull) => {
    let from: { x: number; y: number } | null = null;
    const onTouch = (event: TouchEvent) => {
      const finger = event.touches[0];
      sheet.release(event.timeStamp, event.type === 'touchend');
      const starts = event.type === 'touchstart' && event.touches.length === 1 && upright.matches;
      from = starts && finger && handle.scrollTop <= 0 ? { x: finger.clientX, y: finger.clientY } : null;
      if (from) sheet.touch(from.y, event.timeStamp);
    };
    for (const type of ['touchstart', 'touchend', 'touchcancel'] as const)
      handle.addEventListener(type, onTouch, { ...listen, passive: true });
    handle.addEventListener(
      'touchmove',
      (event) => {
        const finger = event.touches[0];
        if (!from || !finger) return;
        const [x, y] = [Math.abs(finger.clientX - from.x), finger.clientY - from.y];
        if (!sheet.on && (y < 10 || y < x)) return; // a tap that slips is still a tap
        if (event.cancelable) event.preventDefault();
        sheet.follow(finger.clientY, event.timeStamp);
      },
      { ...listen, passive: false },
    );
  };
  pullBy(q('.compare-head'), pull);
  pullBy(viewBox, pull);
  pullBy(
    more,
    createPull(more, () => more.hidePopover?.()),
  );
  /** One finger moving sideways over a page that fits: the pages follow it, and turn when it lets go. */
  let swipe: { x: number; y: number; since: number; by: number; on: boolean; atTop: boolean } | null = null;
  const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startSwipe = (event: TouchEvent) => {
    const finger = event.touches[0];
    if (!finger || event.touches.length > 1 || zoom > 1) return;
    const { clientX: x, clientY: y } = finger;
    if (Math.min(x, innerWidth - x) < SWIPE_EDGE) return;
    const atTop = upright.matches && pagesBox.scrollTop <= 0;
    swipe = { x, y, since: event.timeStamp, by: 0, on: false, atTop };
    pull.touch(y, event.timeStamp);
  };
  const followSwipe = (event: TouchEvent) => {
    const finger = event.touches[0];
    if (!swipe || !finger) return;
    const [x, y] = [finger.clientX - swipe.x, finger.clientY - swipe.y];
    if (pull.on) {
      if (event.cancelable) event.preventDefault();
      return pull.follow(finger.clientY, event.timeStamp);
    }
    if (!swipe.on) {
      if (Math.hypot(x, y) < 10) return;
      const selecting = getSelection()?.isCollapsed === false;
      if (swipe.atTop && y > 1.5 * Math.abs(x) && !selecting && event.cancelable) {
        event.preventDefault();
        hideHint();
        return pull.follow(finger.clientY, event.timeStamp);
      }
      if (Math.abs(x) < 1.5 * Math.abs(y) || selecting || !event.cancelable) {
        swipe = null; // scrolling, or selecting
        return;
      }
      swipe.on = true;
      hideHint();
    }
    if (event.cancelable) event.preventDefault();
    swipe.by = steps[at + (x < 0 ? 1 : -1)] ? x : x / 5; // it gives less where there is no page to turn to
    if (!lessMotion()) pairBox.style.translate = `${swipe.by}px`;
  };
  const endSwipe = (event: TouchEvent) => {
    const ended = swipe;
    swipe = null;
    if (!ended?.on) return;
    const { by, since } = ended;
    const far = Math.abs(by);
    const enough = far > SWIPE_PX || (far > 20 && far / (event.timeStamp - since) > SWIPE_SPEED);
    const to = at + (by < 0 ? 1 : -1);
    const turns = event.type === 'touchend' && enough && Boolean(steps[to]);
    if (turns) showPair(to, true); // the page left fades from where the finger left it
    pairBox.style.translate = '';
    if (lessMotion() || event.touches.length) return; // a second finger: it is a pinch now
    const from = turns ? -Math.sign(by) * SWIPE_PX : by;
    pairBox.animate([{ transform: `translateX(${from}px)` }, { transform: 'none' }], motion());
  };
  const onTouches = (event: TouchEvent) => {
    pull.release(event.timeStamp, event.type === 'touchend');
    endSwipe(event);
    if (event.type === 'touchstart') startSwipe(event);
    const now = event.touches.length === 2 ? fingers(event.touches) : null;
    pinch = now && { ...now, grab: grabAt(now.x, now.y), from: zoom };
    if (pinch) hideHint(); // the first finger was resting, not asking
  };
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const)
    pagesBox.addEventListener(type, onTouches, { ...listen, passive: true });
  pagesBox.addEventListener(
    'touchmove',
    (event) => {
      const now = pinch && fingers(event.touches);
      if (!pinch || !now) return followSwipe(event);
      if (event.cancelable) event.preventDefault();
      const { grab, x, y, apart, from } = pinch;
      setZoom((from * now.apart) / apart, grab, grab.x + now.x - x, grab.y + now.y - y);
    },
    { ...listen, passive: false },
  );
  // Safari on a Mac. On iOS these come with the touches above, which have it in hand.
  let gestureFrom = 1;
  for (const type of ['gesturestart', 'gesturechange'] as const) {
    pagesBox.addEventListener(
      type,
      (event) => {
        event.preventDefault();
        const { scale, clientX, clientY } = event as GestureEvent;
        if (pinch) return;
        if (type === 'gesturestart') gestureFrom = zoom;
        else setZoom(gestureFrom * scale, grabAt(clientX, clientY));
      },
      { ...listen, passive: false },
    );
  }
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
  closeButton.addEventListener(
    'click',
    (event) => (findOver() ? closeFind(pressed(event)) : void closeAnimated(dialog)),
    listen,
  );
  dialog.addEventListener(
    'cancel',
    (event) => {
      event.preventDefault();
      if (findOver()) return closeFind(false);
      void closeAnimated(dialog);
    },
    listen,
  );
  dialog.addEventListener(
    'close',
    () => {
      pairRun?.abort();
      stopSharpening();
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
      openModal(dialog);
      if (nextButton.disabled) closeButton.focus();
      showPair(at);
      readPages(); // a query kept from before: its pages are found again where reading stopped
    },
    close() {
      if (!dialog.open) return Promise.resolve();
      const closed = new Promise<void>((resolve) =>
        dialog.addEventListener('close', () => resolve(), { once: true }),
      );
      void closeAnimated(dialog);
      return closed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort(); // before closing: that close is not the visitor's
      pairRun?.abort();
      dropSharp();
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
