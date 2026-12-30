# 61. The tool has the first screen to itself

Date: 2026-12-30 - Status: accepted

## Context

On a desktop the headline, drop zone and facts took about 630px, so the Questions (ADR 48) showed on the
first screen of most laptops and every monitor. The page looked short, and reading matter competed with
the one thing to do there. Portrait tablets had the same.

## Decision

- **The headline, drop zone and facts are one section, `.first-screen`,** at least as tall as the window
  under the top bar: `100svh` less `--bar`. The questions come after it, so they start below the first
  screen at any window size. Where the tool needs more height, as on most phones, it takes it.
- **`svh`, not `vh` or `dvh`:** the section fits with a phone's address bar showing, and doesn't change
  height as the bar slides away.
- **The drop zone takes up spare height,** to a point; past that the parts are centred.
- **With a file added, or unfinished work from earlier (ADR 47), the section is only as tall as what is
  in it,** so those sit right under the drop zone and not a window further down.

## Consequences

- `--bar` in `base.css` is the top bar's height, also used for `scroll-padding-top` and the Questions
  heading. It is the one length to change with the bar (this replaces ADR 60's note on that).
- `e2e/seo.spec.ts` checks six window sizes.
- The questions are still in the page's HTML, in the same order, for search engines.
