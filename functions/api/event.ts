// POST /api/event - the anonymous usage counter (ADR 0013).
//
// When a job ends, the page sends one coarse event: how it ended, its size rounded to a megabyte,
// its page count rounded up to ten, how many languages were used and, for a visit from a link on one of
// our own sites, that site's name from a fixed list. Nothing else: no file name, no content, no cookie,
// no ID. This function stores exactly those values in Workers Analytics Engine and nothing about the
// request (not the IP, not headers), so totals are all anyone can read.

export const OUTCOMES = ['done', 'failed', 'cancelled'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Our own sites that link here. A fixed list, so this field can never carry an ID or free text. */
export const SOURCES = ['polychat'] as const;
export type Source = (typeof SOURCES)[number];

export interface UsageEvent {
  outcome: Outcome;
  /** File size rounded to the nearest MB (at least 1). */
  megabytes: number;
  /** Page count rounded up to a multiple of 10 (0 if the file never opened). */
  pages: number;
  /** Number of OCR languages used (1-4). */
  languages: number;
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
  const { outcome, megabytes, pages, languages, from, ...rest } = data as Record<string, unknown>;
  if (Object.keys(rest).length) return null;
  if (!OUTCOMES.includes(outcome as Outcome)) return null;
  if (!isInt(megabytes, 1, LIMITS.megabytes)) return null;
  if (!isInt(pages, 0, LIMITS.pages) || pages % 10 !== 0) return null;
  if (!isInt(languages, 1, LIMITS.languages)) return null;
  if (from !== undefined && !SOURCES.includes(from as Source)) return null;
  const event: UsageEvent = { outcome: outcome as Outcome, megabytes, pages, languages };
  if (from !== undefined) event.from = from as Source;
  return event;
}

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

  // blob1 = outcome; blob2 = from, or empty; double1..3 = megabytes, pages, languages. Queries sum
  // them, weighted by _sample_interval (see docs/adr/0013-anonymous-usage-counter.md).
  env.USAGE?.writeDataPoint({
    indexes: [event.outcome],
    blobs: [event.outcome, event.from ?? ''],
    doubles: [event.megabytes, event.pages, event.languages],
  });
  return new Response(null, { status: 204 });
}

/** Any other method: say so plainly rather than falling through to the site's pages. */
export function onRequest(): Response {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
