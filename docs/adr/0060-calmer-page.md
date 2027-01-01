# 60. A calmer page around the tool

Date: 2026-12-30 - Status: accepted

## Context

The page sat on three large blurred colours that drifted all the time, against ADR 39's rule that
nothing moves for decoration. Three glass cards of facts stood between the drop zone and the files, one
of them advice ("Keep it visible") that only matters while a file converts. The maintainer's redesign
(see ADR 59) had a quieter page, and that is what this takes from it.

## Decision

- **The backdrop is still:** one glow at the top over a faint grid, drawn as CSS gradients from the
  tokens `--glow`, `--grid-line` and `--grid-cell`. It is the same on the guides and the 404 page. The grid was of dots
  until 2027-01-01, too faint to notice; the maintainer chose lines that fade down the page, with a few squares tinted
  like selected text, from eight tried on the real page. The squares keep clear of the text on the first screen, so
  a phone has its own two.
- **The top bar stays on screen** on every page, except in windows under 480px tall. The root's
  `scroll-padding-top` is the bar's height, so a card scrolled to or a control reached with Tab is never
  hidden under it.
- **The headline marks one word** as selected text, which is what the tool makes possible. The word is
  `taglineMark` in `brand.json`; the build wraps it in `<mark>`, so the headline is still one line of
  real text for search engines and screen readers.
- **The facts are one row without cards:** never uploaded, time per page, languages.
- **"Keep this tab visible" is said on the converting card,** with the note on saved progress. The
  warning after the tab was hidden stays.

## Changed on 2027-01-01

- **The top bar's buttons are plain until pointed at, and "Star on GitHub" is "GitHub".** The page has one button to
  press. The link shows that the code is open; asking for a star before the tool has done anything is too soon.
- **"Questions" goes to the page's own questions,** which start below the first screen. It is a link within the page,
  so it can't leave one that holds files. Not on phones, and not on the 404 page, which has none.

## Considered

- **A blinking caret after the marked word,** as in the redesign: decoration that never stops.
- **Web fonts,** as in the redesign: the CSP allows none from other sites, and system fonts cost nothing.
- **Category filters on the Questions:** nine questions don't need them, and the section has no script.
- **A notice above the files while converting:** it would push the cards down just as one is clicked.

## Consequences

- Changing the bar's height means changing `--bar` in `base.css` too (ADR 61).
- The README's screenshots and the social card still show the old backdrop until they are made again
  (`docs/RENAMING.md`); that needs a browser.
