# 41. Show where added files went

Date: 2026-12-03 - Status: accepted

## Context

The list of files sits below the drop zone, the language choice and the three facts, and new cards
join its end. Nothing brought them into view. In a 1440 x 757 window (a laptop browser), even the
first file's card started 10 px above the bottom edge, with the pages to try opening below it. After
one file was converted, two more dropped in landed at 1105 and 1411 px, entirely out of sight: the
only sign anything happened was the drop zone's brief press. Their arrival cascade played off screen,
and screen readers heard nothing, as each card arrives with its status already set.

"Convert all files" sat above the list, so once a file was finished it was above that file's card,
away from the files it converts, and itself at the bottom edge.

## Decision

- **The page scrolls to the first new card**, near the top of the window (24 px below it), unless
  that card already starts in the upper half of the window, where its pages have room to open below
  it. The part of the window behind the top bar (ADR 60), and the 24 px under it, do not count as in
  view. The scroll glides, or jumps under `prefers-reduced-motion: reduce`. A card that is not a PDF
  counts, so a rejected file is seen too.
- **Once its pages open, the card is scrolled to again** if it now runs past the bottom of the window.
  The first card is usually the last thing on the page, so the page can be too short to bring it near
  the top until its pages make it taller (a moment later); the first scroll then stops short and the
  card's buttons end up below the fold. Not if the visitor has scrolled, clicked or typed meanwhile.
  This waits for the card's own view transition to apply the change: during its update the card
  keeps its old size.
- **"Convert all files" is an item of the list, just above the first waiting file**, so it sits with
  the files it converts. It moves when that file is converted or removed, and the scroll takes it
  along when it sits above the first new card and both fit in half the window. The list's cards are
  still the files, in the order they were added (`.job`; the item is `#batch`).
- **Each new card glows once on screen:** a ring in the accent colour fades in, holds and fades out
  over `--dur-glow` (1.6 s), starting when the card comes above the lowest quarter of the window, so
  it is never spent off screen. A card scrolled to later glows then; a newer drop stops the watch.
  Opacity only, so it stays under reduced motion (ADR 39); a border, so forced colours keep it.
- **Screen readers hear what was added:** "Added report.pdf.", "Added 3 files.", and how many were
  not PDFs, from a polite status line.

## Consequences

- The drop zone scrolls out of sight after a drop on smaller windows. The visitor's next step (try
  pages, convert) is on the card, and the drop zone is a short scroll up.
- A long glide past many finished files is still one smooth scroll. Should lists grow that long, a
  compacter finished card would help more than a different scroll.
- `ul.jobs` is no longer `:empty` without files (it holds the hidden bar): it hides while it has no
  `.job`. A neighbour for focus after a removal is the next or previous `.job`, never the bar.
- Moving the bar in the page restarts its arrival, so it arrives again in its new place.
