// Anonymous usage counting (ADR 0013): one coarse event per finished job, sent to this site's own
// /api/event. Never a file name, contents, cookie or ID, and nothing is stored on the device for it.
// Skipped when the browser sends Global Privacy Control.
import { type Outcome, type Source, SOURCES, type UsageEvent } from '../../../functions/api/event';

const globalPrivacyControl = () =>
  (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;

/** Our own site whose link opened this page (`?utm_source=polychat`). Any other value is ignored. */
export function linkedFrom(search: string): Source | undefined {
  const source = new URLSearchParams(search).get('utm_source');
  return SOURCES.find((known) => known === source);
}

/** Report how a job ended. Fire-and-forget: it can never slow down or break a job. */
export function countJob(outcome: Outcome, fileBytes: number, pages: number, languages: number): void {
  if (globalPrivacyControl() || !('sendBeacon' in navigator)) return;
  const event: UsageEvent = {
    outcome,
    megabytes: Math.max(1, Math.round(fileBytes / 1e6)),
    pages: Math.ceil(pages / 10) * 10,
    languages: Math.min(Math.max(languages, 1), 4),
  };
  const from = linkedFrom(location.search);
  if (from) event.from = from;
  // A string body goes as text/plain: a simple request, no CORS preflight. The function parses it.
  navigator.sendBeacon('/api/event', JSON.stringify(event));
}
