# 63. A sample to try

Date: 2026-12-30 - Status: accepted

## Context

A visitor without a scan at hand can't see what the tool does, and some won't hand a private document
to a site they have just met, whatever it says about privacy.

## Decision

- **"No scan? Try a sample"** sits at the end of the language row under the drop zone, so the panel is no
  taller. It adds six pages as if they had been dropped: the visitor can try a few, and converts them.
  Nothing converts by itself, as for any file (ADR 14).
- **A real scan:** pages 6, 66, 86, 166, 206 and 246 of _The Mummy_, Volume 1 (1827), from the benchmark's
  `historical-1827` category. Public domain, on yellowed paper. Six pages, the fewest
  that offer trying some first (ADR 64), and enough for the finished card's chart (ADR 59).
  `scripts/sample-pdf.ts` makes the file. Page 66 took page 36's place on 2026-12-31: that page's worn "36"
  was read as "86", a poor first impression.
- **One page has an old text layer** (page 66, since 2026-12-31), so that the comparison shows bad hidden text
  being replaced, not only missing text added. The mistakes are real ones: it is what Tesseract reads from a
  copy of the scan 320 pixels wide. The other five have none.
- **"Still not convinced?"** Once it is converted, its card ends with a link to the original scan,
  under Details and away from the downloads. Anyone can open it in their own reader, search it, and compare it with what came out, without taking our word. Before that there is nothing to compare it with, and it
  could be taken for the result.
- **Downloaded only when asked for** (2.4 MB) and not stored for offline use (ADR 46): someone offline
  has the tool already.
- **Not counted** (ADR 13). The totals are of people's own files. That holds for "Convert again" on it
  too. The sample downloaded and then dropped by hand is a file like any other.
- **Not saved for resuming, and no question on leaving:** it is a click away.

## Considered

- **A page drawn for the purpose:** cleaner than anything people scan, so it would promise too much.
- **Showing a finished result without converting:** quicker, but it wouldn't show the tool working on
  the visitor's own computer.

## Consequences

- It is English. With another language chosen it reads worse, and the card's language hint says so, as
  for any file.
- Tests: `e2e/usage.spec.ts` (added, converted, not counted, nothing saved, no question on leaving) and
  `scripts/check-dist.ts` (the file is in the build).
