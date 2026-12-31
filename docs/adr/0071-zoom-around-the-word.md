# 71. Zooming keeps the word being checked, and the arrows move over a zoomed page

Date: 2026-12-31 - Status: accepted - Changes two points of ADR 67

## Context

A UX review of the comparison's zoom found two ways to lose one's place:

- The buttons and keys zoomed on the middle of what shows. The way to check a word is to step to it (ADR 68) or
  find it (ADR 49), then zoom in. Of the first 60 doubtful words of a typescript, 30 were out of view at 200%
  and 45 at 300%.
- Left and right moved over a zoomed page only with the focus on the page, and turned it otherwise. The focus is
  nearly always on a button, so the key that should show the end of a line showed another page.

## Decision

- **A step from a button or key zooms around the word being checked,** if it is on screen: the doubtful word
  looked at or, of the find box's matches, the one nearest the middle; with both, what was used last. It is
  scrolled wholly into view if the step made it outgrow an edge. With neither on screen, the middle, as
  before: someone who scrolled away is looking at something else.
- **While zoomed in, all four arrow keys move over the page** wherever the focus is, but for the find box (they
  move the caret) and the phone's switch of sides (they switch it). Previous and Next turn pages. When the page
  fits, left and right turn it, as before.

## Consequences

- A pinch and Ctrl with the wheel still hold the spot under the fingers or pointer.
- Zoomed in, turning pages from the keyboard takes the buttons.
- Tests: `e2e/check-and-download.spec.ts`.
