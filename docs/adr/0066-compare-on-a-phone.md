# 66. On a phone the comparison shows one side at a time, the searchable one first

Date: 2026-12-31 - Status: accepted - Builds on ADR 36, 39, 42 and 49

## Context

Side by side, the comparison (ADR 36) has the original on the left and the result on the right. At 640
pixels or less the two were stacked, the original on top, and only that one fitted on the screen. Someone
who opened it saw a page whose text often can't be selected and could take it for the result. And the two
look the same: a page's image is never changed, so scrolling to the second one showed no difference either.

## Decision

At 640 pixels or less:

- **A switch, "Searchable" and "Original", above the page.** The searchable side is chosen each time the
  dialog opens; moving to another page keeps the choice. It is a radio group: on it the arrow keys choose
  the side, elsewhere in the dialog they still turn the page.
- **Both sides lie in the same place**, one hidden, so switching keeps the scroll position. The hidden side
  stays laid out: its text layer is scaled from its box, and the find box (ADR 49) counts both. The
  captions keep to one line, so neither page sits lower than the other.
- **The words read are tinted on the searchable side** (`--paper-read`), and its caption says they can be
  selected. That is the difference to see when switching.
- **The find box shows the side that has the match**, while typing and from its arrows, if the side showing
  has none on that page.
- **Only `transform` and `opacity` animate** (ADR 39). The switch's marker slides and its labels, drawn once
  in each colour, cross-fade. The result fades over the original, which stays solid below it: fading both
  would let the background through halfway. Reduced motion keeps the fades and drops the slide. A side
  chosen from the keyboard or by the find box shows at once.

Wider windows are as before: both sides, no switch, no tint.

## Considered and rejected

- **The result stacked on top.** The original is then the one nobody sees, and the two still look alike.
- **A slider wiping one page over the other.** Made for images that differ; these don't.

## Consequences

- On a phone both sides are never on screen together. The find box's status still counts pages with a match
  on either side.
- The caption's "select tinted words" is true only at this width, so it has its own text (`.label-phone`).
- Tests: `e2e/check-and-download.spec.ts`.
