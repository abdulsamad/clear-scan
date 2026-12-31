# 55. Questions open with their height

Date: 2026-12-10 - Status: accepted

## Context

The Questions section, on the home page and on every guide (ADR 54), is a list of native `<details>`.
An answer appeared at full height in one frame and pushed everything below it down at once, with only
a fade on the text; closing removed it in one frame. ADR 39 keeps motion to `transform` and `opacity`
and moves layout through view transitions, never by animating sizes. Neither fits here: a transform
can't make room for the answer, and a view transition needs script, which the guides don't have.

## Decision

- **An answer grows to its height while it fades in, and shrinks while it fades out.** This is ADR 39's
  "continuity" purpose: the text below slides instead of jumping. It is the one place a size animates.
  Since 2026-12-31 a finished file's "Details" (ADR 59) opens the same way, by the same rules.
- **CSS only.** The answer sits in one element (`.answer`) inside `::details-content`, a one-row grid
  whose row goes from `0fr` to `1fr`. Chrome, Firefox and Safari animate that, whereas
  `interpolate-size` (animating to `auto`) is Chrome-only. `content-visibility` changes discretely
  (`allow-discrete`), so a closing answer stays drawn until its height reaches 0.
- **ADR 39's timing.** Opening takes `--dur-base`, closing `--dur-fast`, both `--ease-out`, and
  transitions rather than keyframes, so a second click part-way turns the motion around where it is.
- **Reduced motion keeps the fade and drops the height**, as ADR 39 says: the answer opens at once and
  fades in.
- **Still `<details>`.** Keyboard, screen readers and the browser's find-in-page behave as before.

## Considered

- **Measuring the height in script** (common in component libraries) works everywhere, but the guides
  have no script and the home page's FAQ shouldn't need any.
- **`interpolate-size: allow-keywords`** (the pattern in Chrome's web guidance for `<details>`): simpler, but
  Firefox and Safari would open and close at once.

## Consequences

- Each frame of the 160-240 ms lays out the page below the answer, only while it moves. The section is
  at the end of each page, with only the footer below it.
- Browsers without `::details-content` (before Chrome 131, Firefox 143 and Safari 18.4) open and close
  answers at once, as before; the fade still plays where `@starting-style` is supported.
- WebKit (27.2, measured 2026-12-31) opens smoothly but closes at once: it doesn't hold `content-visibility` back for
  the transition. Keeping the closed content drawn instead would cost the browser's find-in-page.
- `.answer` clips its content (`overflow: clip`). Focus rings on links in answers (2 px plus a 2 px
  offset) fit inside its 4 px top and 16 px side and bottom padding.
- The e2e test for the section checks that an opened answer ends fully opaque and unclipped in each
  engine, and is hidden again once closed.
