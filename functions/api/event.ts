// POST /api/event - the anonymous usage counter (ADR 0013).
//
// When a job ends, the page sends one coarse event: how it ended, its size rounded to a megabyte,
// its page count rounded up to ten, how many languages were used, whether it was started from "Convert
// again", whether pages were tried first and, for a finished file, roughly what share of its pages read
// with low confidence and on what share no text was found (a rough step each). A visit from a link on one
// of our own sites adds that site's name, from a fixed list. Nothing else: no file
// name, no content, no cookie, no ID. This function stores exactly those values in Workers Analytics
// Engine and nothing about the request (not the IP, not headers), so totals are all anyone can read.

export const OUTCOMES = ['done', 'failed', 'cancelled'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Our own sites that link here. A fixed list, so this field can never carry an ID or free text. */
export const SOURCES = ['polychat'] as const;
export type Source = (typeof SOURCES)[number];

/**
 * A share of pages, as a step: 0 none; 1 some, but under 10%; 2 from 10% to under 50%; 3 half or more;
 * 4 no pages to take a share of, which is not "none". Never the share itself, or a page count.
 */
export type Share = 0 | 1 | 2 | 3 | 4;
export type Flag = 0 | 1;

export interface UsageEvent {
  outcome: Outcome;
  /** File size rounded to the nearest MB (at least 1). */
  megabytes: number;
  /** Page count rounded up to a multiple of 10 (0 if the file never opened). */
  pages: number;
  /** Number of OCR languages used (1-4). */
  languages: number;
  /**
   * 1 if the file's card was made by the "Convert again" button, 1 if a try of some of its pages
   * finished before it was converted. Sent together; missing from pages cached before they existed.
   */
  again?: Flag;
  tried?: Flag;
  /**
   * Only with `done`, and then always (from pages that send `again` and `tried`). `low`: of the pages
   * OCR found text on, the share that read below the low-confidence limit. `blank`: of the pages put
   * through OCR, the share no text was found on, blank to look at or not (ADR 57's unread pages are
   * among them).
   */
  low?: Share;
  blank?: Share;
  /** Which of our own sites linked here. Left out for every other visit. */
  from?: Source;
}

/** Upper bounds well past anything real; anything outside them is rejected, not clamped. */
const LIMITS = { megabytes: 4096, pages: 100_000, languages: 4 };
const MAX_BODY_BYTES = 256;

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** The event if `body` is exactly a valid one, otherwise null. Unknown fields are rejected too. */
export function parseEvent(body: string): UsageEvent | null {
  if (body.length > MAX_BODY_BYTES) return null;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const { outcome, megabytes, pages, languages, again, tried, low, blank, from, ...rest } = data as Record<
    string,
    unknown
  >;
  if (Object.keys(rest).length) return null;
  if (!OUTCOMES.includes(outcome as Outcome)) return null;
  if (!isInt(megabytes, 1, LIMITS.megabytes)) return null;
  if (!isInt(pages, 0, LIMITS.pages) || pages % 10 !== 0) return null;
  if (!isInt(languages, 1, LIMITS.languages)) return null;
  const event: UsageEvent = { outcome: outcome as Outcome, megabytes, pages, languages };
  // A page cached before the fields below existed (the service worker keeps one, ADR 46) sends none of
  // them: still counted, as it always was. Any other mix is not an event this site's pages send.
  const flagged = again !== undefined || tried !== undefined;
  const scored = low !== undefined || blank !== undefined;
  if (flagged) {
    if (!isInt(again, 0, 1) || !isInt(tried, 0, 1)) return null;
    event.again = again as Flag;
    event.tried = tried as Flag;
  }
  // How the pages read is known only for a finished file, and every page that sends it sends the flags.
  if (scored !== (flagged && outcome === 'done')) return null;
  if (scored) {
    if (!isInt(low, 0, 4) || !isInt(blank, 0, 4)) return null;
    event.low = low as Share;
    event.blank = blank as Share;
  }
  if (from !== undefined) {
    if (!flagged || !SOURCES.includes(from as Source)) return null;
    event.from = from as Source;
  }
  return event;
}

/**
 * What a column added after the first four holds: the value plus one, so that 0 - which Analytics
 * Engine also gives for rows written before the column existed - only ever means "not sent".
 */
const sent = (value: number | undefined): number => (value === undefined ? 0 : value + 1);

interface AnalyticsEngineDataset {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

interface Env {
  /** Bound in wrangler.toml. Absent in plain local previews, where events are dropped. */
  USAGE?: AnalyticsEngineDataset;
}

export async function onRequestPost({ request, env }: { request: Request; env: Env }): Promise<Response> {
  // Only the site's own pages may report (browsers always send Sec-Fetch-Site). This keeps other
  // sites from posting events; it is not a defence against someone scripting fake ones by hand.
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES)
    return new Response(null, { status: 413 });

  const event = parseEvent(await request.text());
  if (!event) return new Response(null, { status: 400 });

  // blob1 = outcome; blob2 = from, or empty; double1..3 = megabytes, pages, languages; double4..7 = low,
  // blank, again, tried, each plus one (0: not sent). Columns are only ever added at the end: the rows
  // already stored keep theirs. Queries sum them, weighted by _sample_interval (see
  // docs/adr/0013-anonymous-usage-counter.md).
  env.USAGE?.writeDataPoint({
    indexes: [event.outcome],
    blobs: [event.outcome, event.from ?? ''],
    doubles: [
      event.megabytes,
      event.pages,
      event.languages,
      sent(event.low),
      sent(event.blank),
      sent(event.again),
      sent(event.tried),
    ],
  });
  return new Response(null, { status: 204 });
}

/** Any other method: say so plainly rather than falling through to the site's pages. */
export function onRequest(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
