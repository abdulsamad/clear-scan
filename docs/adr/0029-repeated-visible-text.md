# 29. A page whose OCR only repeats its visible text is kept as is

Date: 2026-12-01 - Status: accepted

## Context

A page counts as having real text when it shows at least 50 visible glyphs and images cover under
half of it (ADR 12). A born-digital page with a full-page background image (a letterhead, a designed
report, a certificate) fails the second test, so it was read by OCR. Its visible text stays (only
invisible text is ever removed), so the new layer repeated it: every word was found twice in search and
pasted twice.

Raising the coverage limit, or keeping any page with enough text drawn on top of its image, would
also keep scans that carry a line of real text, such as a database's "downloaded from" stamp, which
must still be read.

## Decision

Such a page is still read, as before. Then, unless OCR is forced, what OCR read is compared with the
page's visible text (`repeatsVisibleText` in `packages/core/src/classify.ts`): if at least 80% of it
(`MIN_REPEATED_SHARE`), as pairs of neighbouring characters, is text the page already shows, the page
is kept exactly as it is, as a page with real text would have been. `analysePage` now also collects the
visible glyphs' characters for this.

Character pairs, compared case-insensitively without spaces and with ligatures unfolded (NFKC), keep the
comparison tolerant of OCR's misreadings and of the order pdf.js draws words in. A page needs 50 visible
glyphs to be compared at all, and an empty reading is never a repeat.

`PIPELINE_VERSION` is 6: saved results from before may hold a layer for such a page.

## Consequences

- Born-digital pages with a background image are kept as is, without a second copy of their text. They
  still take the time of an OCR reading, as before.
- A scan with a stamp or header in real text is still read: the stamp is a small share of what OCR
  finds there. A page whose image shows text of its own beyond a fifth of the reading (a screenshot, a
  scanned table) is also still read, and its real text is then repeated, as before.
- Old invisible text on a kept page stays, as on any kept page.
- Tests: `packages/core/test/classify.test.ts` (what counts as a repeat), `pipeline.test.ts` (a page
  with a background kept, read when its image has text of its own, read when OCR is forced).
