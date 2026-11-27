# 9. Throughput in hidden tabs - INCONCLUSIVE by automation; keep the warning

Date: 2026-11-27 - Status: accepted - Spike: `tools/spikes/background.spike.ts`

## What happened

Playwright emulates focus for every page it controls, so its pages always report
`document.hidden === false` - in a second window, a minimised window, or a background tab - even with
Chromium's throttling flags re-enabled. Automated measurement of real throttling is not possible
with Playwright.

Earlier manual evidence: with the app's page hidden in an embedded Chromium, a 1,244-page run slowed
from about 85 to about 14 pages per minute (roughly 6x), and recovered as soon as it was visible again.

## Decision

Keep the in-app guidance ("keep this tab visible") and the warning shown after the page was hidden.

## Manual check (real Chrome, about 3 minutes)

Open the site, start a long PDF, note the page counter, switch to another tab for 2 minutes, switch
back and note the counter again; compare with 2 minutes visible. Record the result here.
