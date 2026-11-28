// Anonymous usage counting (ADR 0013): one coarse event per finished job, sent to this site's own
// /api/event. Never a file name, contents, cookie or ID. Off when the browser asks sites not to
// track (Global Privacy Control, Do Not Track) or when the visitor turns it off in the footer.
import type { Outcome, UsageEvent } from '../../../functions/api/event';

const OPT_OUT_KEY = 'ocr-usage-off';

type Reason = 'counting' | 'opted-out' | 'browser-signal';

function browserSaysDontTrack(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1';
}

function optedOut(): boolean {
  try {
    return localStorage.getItem(OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

function state(): Reason {
  if (browserSaysDontTrack()) return 'browser-signal';
  return optedOut() ? 'opted-out' : 'counting';
}

/** Report how a job ended. Fire-and-forget: it can never slow down or break a job. */
export function countJob(outcome: Outcome, fileBytes: number, pages: number, languages: number): void {
  if (state() !== 'counting' || !('sendBeacon' in navigator)) return;
  const event: UsageEvent = {
    outcome,
    megabytes: Math.max(1, Math.round(fileBytes / 1e6)),
    pages: Math.ceil(pages / 10) * 10,
    languages: Math.min(Math.max(languages, 1), 4),
  };
  // A string body goes as text/plain: a simple request, no CORS preflight. The function parses it.
  navigator.sendBeacon('/api/event', JSON.stringify(event));
}

/** The footer line that says what is counted, with the switch to turn it off (or back on). */
export function initUsageNote(): void {
  const note = document.getElementById('usage-note');
  const text = document.getElementById('usage-text');
  const toggle = document.getElementById('usage-toggle') as HTMLButtonElement | null;
  if (!note || !text || !toggle) return;
  const render = () => {
    const current = state();
    text.textContent = {
      counting: 'Counts anonymous totals (jobs, MB, pages) - never file names or contents.',
      'opted-out': 'Not counting your usage.',
      'browser-signal': 'Not counting your usage - your browser asks sites not to track.',
    }[current];
    toggle.hidden = current === 'browser-signal';
    toggle.textContent = current === 'counting' ? "Don't count me" : 'Count me again';
  };
  toggle.addEventListener('click', () => {
    try {
      if (optedOut()) localStorage.removeItem(OPT_OUT_KEY);
      else localStorage.setItem(OPT_OUT_KEY, '1');
    } catch {
      // storage blocked: the choice can't be remembered, and counting needs nothing stored
    }
    render();
  });
  render();
}
