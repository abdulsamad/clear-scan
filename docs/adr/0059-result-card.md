# 59. A finished card: files first, then the pages

Date: 2026-12-30 - Status: accepted

## Context

A finished card put its downloads last, below four boxed figures and a closed "Details" that held the
confidence chart. The chart is what tells a visitor where to look, and few would open it. It named a
page's confidence but not what was read there, and the comparison (ADR 44) could only be opened from
the button or from a page worth checking. Copying the text meant downloading the text file first.

The maintainer brought a redesign made elsewhere. Its result card was better laid out; its code was a
demo in React with simulated results, so only the layout was taken.

## Decision

- **The files come first.** The downloads sit right under the card's status, then the figures as one
  strip, the chart, and "Details" (size bars and text totals).
- **The chart is on the card**, with a panel under it for the chosen page: how it read, its word count,
  the first words read on it, and "Inspect page 7", which opens the comparison there. It starts at the
  first page worth checking, else at page 1. A file of one page shows the panel without a chart.
- **Pointing shows, clicking chooses.** Leaving the chart goes back to the chosen page, so moving the
  pointer down to the button never changes which page it opens. Arrow keys choose. The chart stays one
  slider for screen readers.
- **A bar of several pages** (files over 120 pages) stands for the first page worth checking in it, else
  its first page, and the panel names that page.
  Changed on 2027-01-02: such a bar used to take the warning colour if any page in it was weak, so with 2%
  weak pages 67 of 120 bars had it at 5,000 pages, and 98 at 10,000. Now its height is the average of the
  pages read, and only the share of its pages worth checking is coloured, from its foot and at least 3px
  high. The title says how many pages a bar stands for.
- **Inspecting a page outside ADR 44's plan steps through the whole file**; a page in the plan steps
  through the plan, as before.
- **"Inspect page" says what it is doing itself:** "Opening page 7" while the file opens, and a line in
  the panel if it can't be. The buttons above may be off a phone's screen.
- **"Copy text"** copied what the text file holds. Removed on 2026-12-31 (ADR 72): the text file does that.

## Considered

- **The redesign's own compare view and code:** ours draws the real pages and finds words on both
  sides, and the site uses no framework.
- **Choosing a page on hover alone,** as the redesign does: the way to the button crosses other bars.

## Consequences

- Each page's first 180 characters stay in memory with the card, and in the tab: nothing new is stored or sent.
- `apps/web/test/summary.test.ts` covers which page is shown and how its words are cut;
  `e2e/check-and-download.spec.ts` covers choosing and inspecting.
