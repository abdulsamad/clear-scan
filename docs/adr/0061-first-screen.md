# 61. The tool has the first screen to itself

Date: 2026-12-30 - Status: accepted

## Context

On a desktop the headline, drop zone and facts took about 630px, so the Questions (ADR 48) showed on the
first screen of most laptops and every monitor. The page looked short, and reading matter competed with
the one thing to do there. Portrait tablets had the same. On phones the tool already fills the screen.

## Decision

- **While there are no files, the tool fills the first screen** and the questions start just below it. On
  wide screens the row of headline and drop zone grows, with both centred in it and the drop zone a little
  taller; in one column on a tablet the drop zone grows. In CSS only, from `100svh`.
- **With a file added, or unfinished work from earlier (ADR 47), the page is as compact as before,** so
  those sit right under the drop zone and not below the fold.

## Consequences

- The lengths in `base.css` add up the rest of the first screen (top bar, padding, facts, the space above
  the questions). Changing one of those means changing them; `e2e/seo.spec.ts` checks six window sizes.
- The questions are still in the page's HTML, in the same place, for search engines.
