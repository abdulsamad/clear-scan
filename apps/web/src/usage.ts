// Anonymous usage counting (ADR 0013): one coarse event per finished job, sent to this site's own
// /api/event. Never a file name, contents, cookie or ID, and nothing is stored on the device for it.
// Skipped when the browser sends Global Privacy Control.
import type { Outcome, UsageEvent } from '../../../functions/api/event';

const globalPrivacyControl = () =>
  (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;

/** Report how a job ended. Fire-and-forget: it can never slow down or break a job. */
export function countJob(outcome: Outcome, fileBytes: number, pages: number, languages: number): void {
  if (globalPrivacyControl() || !('sendBeacon' in navigator)) return;
  const event: UsageEvent = {
    outcome,
    megabytes: Math.max(1, Math.round(fileBytes / 1e6)),
    pages: Math.ceil(pages / 10) * 10,
    languages: Math.min(Math.max(languages, 1), 4),
  };
  // A string body goes as text/plain: a simple request, no CORS preflight. The function parses it.
  navigator.sendBeacon('/api/event', JSON.stringify(event));
}
