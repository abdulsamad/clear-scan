// The summary shown when a file is done: a strip of figures, a confidence chart with the chosen page's
// first words (ADR 59), and details (size bars, text totals). Computed and drawn entirely in the page;
// nothing here is sent anywhere.

import type { DoubtfulWord, OcrResult } from '@clearscan/core';
import { LOW_CONFIDENCE } from './confidence';
import { formatDuration, formatSize, formatTilt, formatTurn, plural } from './format';
import { countWords, isWord } from './wording';

export { LOW_CONFIDENCE };
/** The chart draws at most this many bars; longer files group neighbouring pages into one bar. */
export const MAX_BARS = 120;
/** How much of a page's text is shown under the chart, in characters. */
export const EXCERPT_LENGTH = 180;

/**
 * read: OCR'd with text; low: read below LOW_CONFIDENCE; blank: OCR'd, no text; kept: real text
 * already; failed: couldn't be read, kept as it was (ADR 28).
 */
export type PageKind = 'read' | 'low' | 'blank' | 'kept' | 'failed';

export interface PagePoint {
  /** 1-based page number. */
  page: number;
  kind: PageKind;
  /** Mean word confidence 0-100 for read and low pages, otherwise null. */
  confidence: number | null;
  /** Degrees the page's text was tilted and straightened for reading; 0 if it was read as is. */
  skew: number;
  /** Degrees clockwise the page was turned for reading (sideways or upside down text); 0 if not. */
  rotation: number;
  /** A page without text that has writing-sized marks in rows: something on it wasn't read (ADR 57). */
  unreadInk: boolean;
  /** The words read that are the likeliest mistakes, for the comparison to mark (ADR 68). */
  doubtful: readonly DoubtfulWord[];
}

export interface Summary {
  bytesBefore: number;
  bytesAfter: number;
  pages: number;
  /** read + blank + kept + failed = pages. Low-confidence pages count as read. */
  read: number;
  blank: number;
  kept: number;
  failed: number;
  /** Pages whose text was tilted and read from a straightened copy. */
  straightened: number;
  /** Pages whose text ran sideways or upside down and was read from a turned copy. */
  turned: number;
  restored: number;
  elapsedMs: number;
  /** Work time over the pages processed in this run (not restored ones); null if all were restored. */
  secondsPerPage: number | null;
  words: number;
  characters: number;
  languages: readonly string[];
  averageConfidence: number | null;
  /** 1-based numbers of read pages below LOW_CONFIDENCE. */
  lowPages: number[];
  /** 1-based numbers of pages that couldn't be read. */
  failedPages: number[];
  /** 1-based numbers of pages no text was found on, though they are not blank (ADR 57). */
  unreadPages: number[];
  series: PagePoint[];
  /** Each page's word count and first words, in page order. */
  texts: PageText[];
  /** The pages' numbers in the visitor's file, when these are only some of its pages (a try). */
  numbers: readonly number[] | null;
}

export interface PageText {
  words: number;
  excerpt: string;
}

export interface SummaryContext {
  inputBytes: number;
  /** From the visitor's click to the finished file, engine download included. */
  elapsedMs: number;
  /** The part spent on the file itself (after the engine download), for the time per page. */
  workMs: number;
  /** Language names, as shown to the visitor. */
  languages: readonly string[];
  /** See `Summary.numbers`. */
  numbers?: readonly number[];
}

/** The start of a page's text on one line, cut between words where the script has spaces. */
export function pageExcerpt(text: string, max = EXCERPT_LENGTH): string {
  // By code point, so a cut never leaves half a character.
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  if (chars.length <= max) return chars.join('');
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${space > cut.length / 2 ? cut.slice(0, space) : cut}...`;
}

export function summarize(
  result: Pick<OcrResult, 'pdf' | 'pages' | 'restoredPages'>,
  context: SummaryContext,
): Summary {
  const series: PagePoint[] = result.pages.map((page, i) => {
    const hasText = Boolean(page.text.trim());
    const unscored = { confidence: null, skew: 0, rotation: 0, unreadInk: false, doubtful: [] };
    if (page.failed) return { page: i + 1, kind: 'failed', ...unscored };
    if (!page.ocr) return { page: i + 1, kind: 'kept', ...unscored };
    if (!hasText || page.confidence === null)
      return { page: i + 1, kind: 'blank', ...unscored, unreadInk: page.unreadInk };
    const kind = page.confidence < LOW_CONFIDENCE ? 'low' : 'read';
    const { confidence, skew, rotation } = page;
    const doubtful = page.doubtful.filter(({ text }) => isWord(text)); // as the page's words are counted
    return { page: i + 1, kind, confidence, skew, rotation, unreadInk: false, doubtful };
  });
  const scored = series.filter((p) => p.confidence !== null);
  const count = (kind: PageKind) => series.filter((p) => p.kind === kind).length;
  const processed = result.pages.length - result.restoredPages;
  const texts = result.pages.map(({ text }) => ({ words: countWords(text), excerpt: pageExcerpt(text) }));
  const words = texts.reduce((sum, page) => sum + page.words, 0);
  let characters = 0;
  for (const { text } of result.pages) characters += text.replace(/\s/g, '').length;
  return {
    bytesBefore: context.inputBytes,
    bytesAfter: result.pdf.byteLength,
    pages: result.pages.length,
    read: count('read') + count('low'),
    blank: count('blank'),
    kept: count('kept'),
    failed: count('failed'),
    straightened: series.filter((p) => p.skew !== 0).length,
    turned: series.filter((p) => p.rotation !== 0).length,
    restored: result.restoredPages,
    elapsedMs: context.elapsedMs,
    secondsPerPage: processed > 0 ? context.workMs / 1000 / processed : null,
    words,
    characters,
    languages: context.languages,
    averageConfidence: scored.length
      ? scored.reduce((sum, p) => sum + (p.confidence ?? 0), 0) / scored.length
      : null,
    lowPages: series.filter((p) => p.kind === 'low').map((p) => p.page),
    failedPages: series.filter((p) => p.kind === 'failed').map((p) => p.page),
    unreadPages: series.filter((p) => p.unreadInk).map((p) => p.page),
    series,
    texts,
    numbers: context.numbers ?? null,
  };
}

/** What the "Check pages" button on a finished card steps through (ADR 44). */
export interface CheckPlan {
  /** 1-based pages, in order: the ones worth checking, or every page when none is. */
  pages: number[];
  /** The button's text: "Check 3 pages" when some pages are worth checking, else "Compare pages". */
  label: string;
}

/**
 * The pages to compare after converting, or null when every page kept its real text (nothing new to
 * look at). Pages worth checking are the low-confidence ones, the ones that couldn't be read and the
 * ones no text was found on though they aren't blank (ADR 57), each once; with none of those, the
 * whole file is open to look through.
 */
export function checkPlan(
  summary: Pick<Summary, 'pages' | 'kept' | 'lowPages' | 'failedPages' | 'unreadPages'>,
): CheckPlan | null {
  if (summary.kept >= summary.pages) return null;
  const worth = [...new Set([...summary.lowPages, ...summary.failedPages, ...summary.unreadPages])].sort(
    (a, b) => a - b,
  );
  if (worth.length) return { pages: worth, label: `Check ${plural(worth.length, 'page')}` };
  return { pages: Array.from({ length: summary.pages }, (_, i) => i + 1), label: 'Compare pages' };
}

/**
 * The pages the comparison steps through when opened at `page`: the plan's, or the whole file when the
 * page isn't one of them (chosen in the chart, ADR 59).
 */
export function pagesFrom(plan: Pick<CheckPlan, 'pages'>, page: number, total: number): number[] {
  return plan.pages.includes(page) ? plan.pages : Array.from({ length: total }, (_, i) => i + 1);
}

/**
 * Whether the document's language may have been chosen wrong (the hint that follows a try or a
 * conversion): half or more of the pages read by OCR with text came out below LOW_CONFIDENCE. Kept,
 * blank and failed pages say nothing about the language, so they are not counted.
 */
export function languageMayBeWrong(summary: Pick<Summary, 'read' | 'lowPages'>): boolean {
  return summary.read > 0 && summary.lowPages.length * 2 >= summary.read;
}

export interface Bar {
  /** First and last page (1-based) in this bar; the same for one page per bar. */
  from: number;
  to: number;
  /** failed if any page in it failed, else low, read, blank or kept, the first of these it has. */
  kind: PageKind;
  /** Mean confidence of its read and low pages, or null if it has none. */
  confidence: number | null;
  /** How many of its pages are of each kind (a grouped bar can mix them). */
  counts: Record<PageKind, number>;
  /** How many of its pages were tilted and read straightened. */
  tilted: number;
  /** How many of its blank pages are not blank to look at: something on them wasn't read (ADR 57). */
  unread: number;
}

/** One bar per page, or neighbouring pages grouped evenly so there are at most `maxBars`. */
export function chartBars(series: readonly PagePoint[], maxBars = MAX_BARS): Bar[] {
  const size = Math.max(1, Math.ceil(series.length / maxBars));
  const bars: Bar[] = [];
  for (let i = 0; i < series.length; i += size) {
    const group = series.slice(i, i + size);
    const scored = group.filter((p) => p.confidence !== null);
    const has = (kind: PageKind) => group.some((p) => p.kind === kind);
    const kind: PageKind = has('failed')
      ? 'failed'
      : has('low')
        ? 'low'
        : has('read')
          ? 'read'
          : has('blank')
            ? 'blank'
            : 'kept';
    bars.push({
      from: group[0]?.page ?? 0,
      to: group.at(-1)?.page ?? 0,
      kind,
      confidence: scored.length
        ? scored.reduce((sum, p) => sum + (p.confidence ?? 0), 0) / scored.length
        : null,
      counts: {
        read: group.filter((p) => p.kind === 'read').length,
        low: group.filter((p) => p.kind === 'low').length,
        blank: group.filter((p) => p.kind === 'blank').length,
        kept: group.filter((p) => p.kind === 'kept').length,
        failed: group.filter((p) => p.kind === 'failed').length,
      },
      tilted: group.filter((p) => p.skew !== 0).length,
      unread: group.filter((p) => p.unreadInk).length,
    });
  }
  return bars;
}

/** Whether a page is worth a look: low on confidence, not read, or without text though not blank. */
const worthChecking = (point: PagePoint) =>
  point.kind === 'low' || point.kind === 'failed' || point.unreadInk;

/** The page a bar opens: the first one worth checking in it, else its first page. */
export function barPage(bar: Pick<Bar, 'from' | 'to'>, series: readonly PagePoint[]): number {
  return series.slice(bar.from - 1, bar.to).find(worthChecking)?.page ?? bar.from;
}

/** The bar chosen at first: the first with a page worth checking, else the first of all. */
export function firstBar(bars: readonly Bar[], series: readonly PagePoint[]): number {
  const page = series.find(worthChecking)?.page ?? 1;
  return Math.max(
    0,
    bars.findIndex((bar) => bar.from <= page && page <= bar.to),
  );
}

/**
 * How a bar is drawn. One page has its own kind. Several are drawn as what most says how they read
 * (read, kept, blank, and failed only if all did), with the share of them worth checking marked inside:
 * coloured whole for one page, nearly every bar of a long file looks bad (ADR 59).
 */
export function barLook(bar: Bar): { kind: PageKind; worth: number } {
  if (bar.from === bar.to) return { kind: bar.kind, worth: 0 };
  const { read, low, blank, kept, failed } = bar.counts;
  const kind = read || low ? 'read' : kept ? 'kept' : blank ? 'blank' : 'failed';
  const worth = kind === 'failed' ? 0 : (low + failed + bar.unread) / (bar.to - bar.from + 1);
  return { kind, worth };
}

/** "-18%", "+4%" or "same size", for the output size against the input. */
export function sizeChange(before: number, after: number): string {
  if (!before) return '';
  const percent = Math.round(((after - before) / before) * 100);
  if (percent === 0) return 'same size';
  return `${percent > 0 ? '+' : '-'}${Math.abs(percent)}%`;
}

// --- Drawing ------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function stat(label: string, value: string, sub: string | Node): HTMLElement {
  const tile = el('div', 'stat');
  const subLine = el('dd', 'stat-sub');
  subLine.append(sub);
  tile.append(el('dt', 'stat-label', label), el('dd', 'stat-value', value), subLine);
  return tile;
}

const percent = (value: number) => `${Math.round(value)}%`;

function confidenceSub(summary: Summary): string {
  // Low on confidence, or nothing found on a page that isn't blank (ADR 57).
  const worth = summary.lowPages.length + summary.unreadPages.length;
  if (summary.averageConfidence === null) {
    if (!summary.blank) return 'no page needed OCR';
    return worth
      ? `no text found - ${plural(worth, 'page')} worth checking`
      : 'no text found on the pages read';
  }
  if (!worth) return 'average, no pages flagged';
  return `average - ${plural(worth, 'page')} worth checking`;
}

function statTiles(summary: Summary): HTMLElement {
  const list = el('dl', 'stats');
  const change = sizeChange(summary.bytesBefore, summary.bytesAfter);
  const sizeSub = el('span');
  if (change && change !== 'same size') {
    const delta = el('b', `delta ${summary.bytesAfter < summary.bytesBefore ? 'down' : 'up'}`, change);
    sizeSub.append(delta, ` vs ${formatSize(summary.bytesBefore)} original`);
  } else {
    sizeSub.append(`same as the ${formatSize(summary.bytesBefore)} original`);
  }

  // Pages without text that aren't blank to look at are not called blank (ADR 57).
  const unread = summary.unreadPages.length;
  const breakdown = [
    summary.read && `${summary.read.toLocaleString()} read`,
    summary.kept && `${summary.kept.toLocaleString()} kept`,
    summary.blank - unread && `${(summary.blank - unread).toLocaleString()} blank`,
    unread && `${unread.toLocaleString()} without text`,
    summary.failed && `${summary.failed.toLocaleString()} not read`,
  ].filter(Boolean);
  list.append(
    stat('Size', formatSize(summary.bytesAfter), sizeSub),
    stat('Pages', summary.pages.toLocaleString(), breakdown.join(', ')),
    stat(
      'Time',
      formatDuration(summary.elapsedMs),
      summary.secondsPerPage === null
        ? 'every page restored'
        : summary.secondsPerPage < 0.05
          ? 'under 0.1 s per page'
          : `${summary.secondsPerPage.toFixed(1)} s per page`,
    ),
    stat(
      'Confidence',
      summary.averageConfidence === null ? '-' : percent(summary.averageConfidence),
      confidenceSub(summary),
    ),
  );
  return list;
}

function sizeMeters(summary: Summary): HTMLElement {
  const max = Math.max(summary.bytesBefore, summary.bytesAfter, 1);
  const list = el('div', 'meters');
  const row = (name: string, bytes: number, kind: string) => {
    const item = el('div', `meter ${kind}`);
    const track = el('span', 'meter-track');
    const fill = el('span', 'meter-fill');
    fill.style.setProperty('--w', String(bytes / max));
    track.append(fill);
    item.append(el('span', 'meter-name', name), track, el('span', 'meter-value', formatSize(bytes)));
    return item;
  };
  list.append(
    row('Original', summary.bytesBefore, 'before'),
    row('Searchable PDF', summary.bytesAfter, 'after'),
  );
  return list;
}

/** How a blank page that isn't blank to look at is described: in the chart and in the comparison. */
export const UNREAD_LABEL = "No text found, though the page isn't blank - worth checking";
const KIND_LABEL: Record<PageKind, string> = {
  read: 'Read',
  low: `Below ${LOW_CONFIDENCE}% - worth checking`,
  kept: 'Already had text, not read',
  blank: 'No text found',
  failed: "Couldn't be read, kept as it was",
};
/** With neighbouring pages grouped into one bar, its height is their average. */
const GROUPED_READ_LABEL = 'Average of the pages read';
const WORTH_LABEL = "Share of the bar's pages worth checking";

/** What page `page` of the result is called: its number in the visitor's file. */
const numberOf = ({ numbers }: Summary, page: number) => numbers?.[page - 1] ?? page;

function describeBar(bar: Bar, summary: Summary): string {
  const { series } = summary;
  if (bar.from === bar.to) {
    const page = `Page ${numberOf(summary, bar.from)}`;
    if (bar.kind === 'failed') return `${page}: couldn't be read, kept as it was`;
    if (bar.kind === 'kept') return `${page}: already had real text, kept as is`;
    const { skew = 0, rotation = 0, unreadInk = false } = series[bar.from - 1] ?? {};
    if (unreadInk) return `${page}: ${UNREAD_LABEL.charAt(0).toLowerCase()}${UNREAD_LABEL.slice(1)}`;
    if (bar.confidence === null) return `${page}: no text found`;
    const how = [rotation ? `read ${formatTurn(rotation)}` : '', skew ? formatTilt(skew) : ''].filter(
      Boolean,
    );
    return `${page}: ${[`${percent(bar.confidence)} confidence`, ...how].join(', ')}`;
  }
  // A group of pages: its average, and any pages in it that the bar's colour doesn't show.
  const { low, blank, kept, failed } = bar.counts;
  const parts = [
    failed ? `${failed} couldn't be read` : '',
    bar.confidence === null ? '' : `average ${percent(bar.confidence)} confidence`,
    low ? `${low} below ${LOW_CONFIDENCE}%` : '',
    blank ? `${blank} with no text${bar.unread ? ` (${bar.unread} not blank)` : ''}` : '',
    kept ? `${kept} kept as is` : '',
    bar.tilted ? `${bar.tilted} tilted` : '',
  ].filter(Boolean);
  return `Pages ${numberOf(summary, bar.from)}-${numberOf(summary, bar.to)}: ${parts.join(', ')}`;
}

/**
 * Opens a page of the result (1-based) beside its original. Settles once it is open or couldn't be opened; what went
 * wrong is written in `note`.
 */
export type InspectPage = (page: number, note: HTMLElement) => Promise<void>;

interface PagePanel {
  element: HTMLElement;
  show(bar: Bar): void;
}

/** What was read on the chosen page, and the button that opens it beside the original. */
function pagePanel(summary: Summary, onInspect: InspectPage): PagePanel {
  const element = el('div', 'page-panel');
  const body = el('div', 'page-panel-body');
  const readout = el('p', 'readout');
  const facts = el('p', 'page-facts');
  const excerpt = el('p', 'page-excerpt');
  excerpt.dir = 'auto'; // Arabic and Urdu read from the right, whatever the page around them does
  const inspect = el('button', 'btn inspect-page');
  inspect.type = 'button';
  const note = el('p', 'page-note');
  note.setAttribute('role', 'status');
  let page = 1;
  // Opening a large file takes seconds, so the button pressed says so, whichever bar is pointed at then.
  let opening = 0;
  const label = () => {
    inspect.textContent = opening
      ? `Opening page ${numberOf(summary, opening).toLocaleString()}`
      : `Inspect page ${numberOf(summary, page).toLocaleString()}`;
    if (opening) inspect.setAttribute('aria-busy', 'true');
    else inspect.removeAttribute('aria-busy');
  };
  inspect.addEventListener('click', async () => {
    if (opening) return;
    opening = page;
    label();
    try {
      await onInspect(page, note);
    } finally {
      opening = 0;
      label();
    }
  });
  body.append(readout, facts, excerpt, note);
  element.append(body, inspect);
  return {
    element,
    show(bar) {
      page = barPage(bar, summary.series);
      const text = summary.texts[page - 1];
      const words = plural(text?.words ?? 0, 'word');
      readout.textContent = describeBar(bar, summary);
      // A bar of several pages shows one of them: say which.
      facts.textContent =
        bar.from === bar.to ? words : `Page ${numberOf(summary, page).toLocaleString()}: ${words}`;
      excerpt.textContent = text?.excerpt ?? '';
      label();
    },
  };
}

/**
 * The chart and the chosen page under it, for a converted file and for a try. One page has no chart: there is
 * nothing to choose. Null when every page kept its real text, so nothing was read.
 */
export function renderPageCheck(summary: Summary, onInspect: InspectPage): HTMLElement | null {
  if (!summary.read && !summary.blank && !summary.failed) return null;
  const section = el('div', 'page-check');
  const bars = chartBars(summary.series);
  const panel = pagePanel(summary, onInspect);
  if (bars.length > 1) {
    const title = chartTitle(bars);
    section.append(
      el('h4', '', title),
      confidenceChart(summary, bars, title, (bar) => panel.show(bar)),
    );
  } else if (bars[0]) {
    panel.show(bars[0]);
  }
  section.append(panel.element);
  return section;
}

/** Says so when a bar stands for several pages. */
export function chartTitle(bars: readonly Bar[]): string {
  const first = bars[0];
  const size = first ? first.to - first.from + 1 : 1;
  return size > 1 ? `Confidence, ${size.toLocaleString()} pages per bar` : 'Confidence per page';
}

/** What the legend explains, in order; nothing when all bars are drawn alike. */
export function chartLegend(bars: readonly Bar[]): { kind: PageKind; label: string }[] {
  const looks = bars.map(barLook);
  const grouped = bars.some((bar) => bar.from !== bar.to);
  const marked = looks.some(({ worth }) => worth > 0);
  // A last bar of one weak page is coloured whole: all of its pages, so the share's entry covers it.
  const kinds = (['read', 'low', 'kept', 'blank', 'failed'] as const).filter(
    (kind) => looks.some((look) => look.kind === kind) && !(kind === 'low' && marked),
  );
  const entries = kinds.map((kind) => ({
    kind: kind as PageKind,
    label: kind === 'read' && grouped ? GROUPED_READ_LABEL : KIND_LABEL[kind],
  }));
  if (marked) entries.push({ kind: 'low', label: WORTH_LABEL });
  return entries.length > 1 ? entries : [];
}

function confidenceChart(
  summary: Summary,
  bars: readonly Bar[],
  title: string,
  onShow: (bar: Bar) => void,
): HTMLElement {
  const wrap = el('div', 'chart-wrap');
  const chart = el('div', 'chart');
  // A slider over the bars: screen readers pass its arrow keys through and read each bar's value.
  chart.tabIndex = 0;
  chart.setAttribute('role', 'slider');
  chart.setAttribute('aria-label', title);
  chart.setAttribute('aria-valuemin', '1');
  chart.setAttribute('aria-valuemax', String(bars.length));
  if (bars.length > 60) chart.classList.add('dense');

  const threshold = el('div', 'threshold');
  threshold.style.setProperty('--y', String(LOW_CONFIDENCE / 100));
  threshold.append(el('span', '', `${LOW_CONFIDENCE}%`));
  const plot = el('div', 'bars');
  for (const bar of bars) {
    const { kind, worth } = barLook(bar);
    const band = el('span', 'bar');
    band.dataset.kind = kind;
    const mark = el('i');
    // Pages kept as they were have no confidence: drawn as an outline, the full height of the chart.
    const height = kind === 'kept' || kind === 'failed' ? 1 : (bar.confidence ?? 0) / 100;
    mark.style.setProperty('--h', String(height));
    if (worth) {
      const part = el('b');
      part.style.setProperty('--worth', String(worth));
      mark.append(part);
    }
    band.append(mark);
    plot.append(band);
  }
  chart.append(threshold, plot);

  // Pointing at a bar shows it; a click or an arrow key chooses it. Leaving the chart goes back to the
  // chosen bar, so the way down to "Inspect page" doesn't change which page it opens.
  let chosen = 0;
  const show = (index: number) => {
    const bar = bars[index];
    if (!bar) return;
    plot.querySelector('.bar.active')?.classList.remove('active');
    plot.children[index]?.classList.add('active');
    onShow(bar);
  };
  const choose = (index: number) => {
    const bar = bars[index];
    if (!bar) return;
    chosen = index;
    plot.querySelector('.bar.chosen')?.classList.remove('chosen');
    plot.children[index]?.classList.add('chosen');
    show(index);
    chart.setAttribute('aria-valuenow', String(index + 1));
    chart.setAttribute('aria-valuetext', describeBar(bar, summary));
  };
  choose(firstBar(bars, summary.series));
  const pointedAt = (event: MouseEvent) => {
    const rect = plot.getBoundingClientRect();
    const index = Math.floor(((event.clientX - rect.left) / rect.width) * bars.length);
    return Math.min(bars.length - 1, Math.max(0, index));
  };
  plot.addEventListener('pointermove', (event) => show(pointedAt(event)));
  plot.addEventListener('pointerleave', () => show(chosen));
  plot.addEventListener('click', (event) => choose(pointedAt(event)));
  chart.addEventListener('keydown', (event) => {
    const last = bars.length - 1;
    const from = chosen;
    const next = {
      ArrowRight: from + 1,
      ArrowUp: from + 1,
      ArrowLeft: from - 1,
      ArrowDown: from - 1,
      PageUp: from + 10,
      PageDown: from - 10,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(Math.min(last, Math.max(0, next)));
  });

  wrap.append(chart);
  const entries = chartLegend(bars);
  if (entries.length) {
    const legend = el('ul', 'legend');
    for (const { kind, label } of entries) {
      const item = el('li');
      item.dataset.kind = kind;
      item.append(el('span', 'swatch'), label);
      legend.append(item);
    }
    wrap.append(legend);
  }
  return wrap;
}

function textTotals(summary: Summary): HTMLElement {
  const list = el('dl', 'totals');
  const add = (term: string, value: string) => {
    const row = el('div');
    row.append(el('dt', '', term), el('dd', '', value));
    list.append(row);
  };
  add('Words', summary.words.toLocaleString());
  add('Characters', summary.characters.toLocaleString());
  add('Languages', summary.languages.join(', '));
  add('Pages read with OCR', summary.read.toLocaleString());
  // Only the copy Tesseract reads is straightened; the pages in the file stay exactly as scanned.
  if (summary.straightened) add('Tilted, read straightened', summary.straightened.toLocaleString());
  if (summary.turned) add('Sideways or upside down, read turned', summary.turned.toLocaleString());
  if (summary.kept) add('Kept as is (real text)', summary.kept.toLocaleString());
  if (summary.blank) add('No text found', summary.blank.toLocaleString());
  if (summary.unreadPages.length) add('Of those, not blank', summary.unreadPages.length.toLocaleString());
  if (summary.failed) add("Couldn't be read, kept as they were", summary.failed.toLocaleString());
  if (summary.restored) add('Restored from an earlier run', summary.restored.toLocaleString());
  return list;
}

/** The summary block for a finished file. */
export function renderSummary(summary: Summary, fileName: string, onInspect: InspectPage): HTMLElement {
  const section = el('section', 'summary');
  section.setAttribute('aria-label', `Summary of ${fileName}`);
  const details = el('details', 'more');
  const body = el('div', 'more-body');
  body.append(el('h4', '', 'File size'), sizeMeters(summary), el('h4', '', 'Text'), textTotals(summary));
  details.append(el('summary', '', 'Details'), body);
  section.append(statTiles(summary));
  section.append(renderPageCheck(summary, onInspect) ?? '', details);
  return section;
}
