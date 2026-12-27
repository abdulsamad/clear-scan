// Anonymous usage counting (ADR 0013): one coarse event per finished job, sent to this site's own
// /api/event. Never a file name, contents, cookie or ID, and nothing is stored on the device for it.
// Skipped when the browser sends Global Privacy Control.
import type { OcrResult } from '@clearscan/core';
import {
  type Flag,
  type Outcome,
  type Share,
  type Source,
  SOURCES,
  type UsageEvent,
} from '../../../functions/api/event';
import { LOW_CONFIDENCE } from './confidence';

const globalPrivacyControl = () =>
  (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;

/**
 * How much of `whole` is `part`, as a step: none, under 10%, under 50%, half or more. With no `whole` to
 * measure it is a step of its own (4), so a file OCR read nothing of never counts as one that read well.
 */
export function shareOf(part: number, whole: number): Share {
  if (whole <= 0) return 4;
  if (part <= 0) return 0;
  if (part * 10 < whole) return 1;
  return part * 2 < whole ? 2 : 3;
}

/**
 * How a finished file's pages read, as the two shares the event carries. Pages are told apart as the
 * summary tells them (summary.ts): `low` is the share of pages OCR found text on that read below
 * LOW_CONFIDENCE; `blank` is the share of pages put through OCR on which no text was found. A page with
 * marks nobody could read (`unreadInk`, ADR 57) is one of those: the event does not tell it from a
 * blank one. Pages kept as they were, and pages that couldn't be read, are in neither share.
 */
export function pageShares(pages: OcrResult['pages']): { low: Share; blank: Share } {
  let read = 0;
  let low = 0;
  let blank = 0;
  for (const page of pages) {
    if (!page.ocr) continue;
    if (!page.text.trim() || page.confidence === null) blank++;
    else {
      read++;
      if (page.confidence < LOW_CONFIDENCE) low++;
    }
  }
  return { low: shareOf(low, read), blank: shareOf(blank, read + blank) };
}

/** Our own site whose link opened this page (`?utm_source=polychat`). Any other value is ignored. */
export function linkedFrom(search: string): Source | undefined {
  const source = new URLSearchParams(search).get('utm_source');
  return SOURCES.find((known) => known === source);
}

/** What is known about a job besides how it ended. */
export interface JobFacts {
  fileBytes: number;
  /** Page count; 0 if the file never opened. */
  pages: number;
  languages: number;
  /** Its card was made by "Convert again". */
  again: boolean;
  /** A try of some of its pages finished before it was converted. */
  tried: boolean;
  /** The finished file's pages; not for a job that failed or was cancelled. */
  result?: OcrResult['pages'];
}

/** The one event for a job: every value rounded or put in steps, nothing that names the file. */
export function usageEvent(outcome: Outcome, facts: JobFacts, from?: Source): UsageEvent {
  const flag = (on: boolean): Flag => (on ? 1 : 0);
  return {
    outcome,
    megabytes: Math.max(1, Math.round(facts.fileBytes / 1e6)),
    pages: Math.ceil(facts.pages / 10) * 10,
    languages: Math.min(Math.max(facts.languages, 1), 4),
    again: flag(facts.again),
    tried: flag(facts.tried),
    ...(outcome === 'done' && facts.result ? pageShares(facts.result) : {}),
    ...(from ? { from } : {}),
  };
}

/** Report how a job ended. Fire-and-forget: it can never slow down or break a job. */
export function countJob(outcome: Outcome, facts: JobFacts): void {
  if (globalPrivacyControl() || !('sendBeacon' in navigator)) return;
  // A string body goes as text/plain: a simple request, no CORS preflight. The function parses it.
  navigator.sendBeacon('/api/event', JSON.stringify(usageEvent(outcome, facts, linkedFrom(location.search))));
}
