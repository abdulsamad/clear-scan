# 69. A page whose layout broke up is read again with one grey for ink

Date: 2026-12-31 - Status: accepted - Changes the second reading of ADR 65; builds on ADR 10 and 52

## Context

ADR 65 reads a page with dropped lines again as one block of text. That can't help a page in columns, which
one block runs together, so `register-columns` (7 pt print in two columns, every second page smeared) stayed
at 11.83% errors. Native Tesseract gets 3.91% on CI.

Changing one setting at a time on its 12 pages found one cause: how ink is told from paper. We use the paper
around each pixel (Sauvola, ADR 52); native Tesseract uses one grey for the whole page (Otsu). With Otsu and
nothing else changed, the errors were 3.68%. Cleaning, the noisy-row setting and straightening made little
difference. With Sauvola, layout analysis found about twice as many blocks and 16-35 lines that came out
empty, against 1-4 with Otsu. One page was read straight across its columns at the top: every word there, in
the wrong order.

Otsu can't be the rule: on four pages of each category it took `photo` from 0.02% to 20.35% and `letters`
from 6.51% to 33.43%.

## Decision

In `readMissedLines` (`packages/core/src/engine/tesseract.ts`):

- **A page is read again** if it has a line that came out empty and much of its writing was missed (ADR 65,
  unchanged), or if it has at least 10 empty lines, whatever was missed.
- **First with Otsu**, layout analysis as usual. That reading is sound if it has at most half of the first
  one's empty lines, at least three quarters as many words, and a confidence of 50 or more and at most 5
  points less, and does not lose writing: at most 25 more marks, and 5% of the page's, lie outside its words. If it is not, the first reading is kept and nothing more is tried.
- **Then with Otsu as one block.** It is kept if it is sound too, loses no writing the Otsu reading had, and has
  at least 0.9 of that reading's words in the same order, as on pages of one column. Otherwise the Otsu reading
  is kept.
- The usual settings are put back after each reading, also when it fails. If one fails, the best reading so
  far is kept and the worker replaced before the next page (ADR 28).
- `PIPELINE_VERSION` is 14.

## Measured

On one Linux arm64 server with 2 cores, the pinned Chromium and SIMD core, one worker, `main` and this change
in turn on each page. Time is for reading only.

| Pages                               | Errors before | Now   | Time before | Now     |
| ----------------------------------- | ------------- | ----- | ----------- | ------- |
| `register-columns` (12)             | 11.83%        | 3.68% | 137.3 s     | 263.5 s |
| `register` (12)                     | 4.16%         | 3.59% | 72.3 s      | 94.7 s  |
| The register scan of ADR 65 (11)    | -             | -     | 59.5 s      | 63.6 s  |
| Nine other categories, 4 pages each | -             | same  | 168.7 s     | 162.3 s |

- **The nine others** (`letters`, `typescripts`, `chinese`, `photo`, `two-column`, `historical-1827`, `urdu`,
  `arabic`, `clean`) had the same errors and as many readings as before, so their time differs by chance.
- **The register scan:** ten pages read exactly as before. The smeared one reads about as well as with ADR
  65: some words better, some worse, a few stray marks at the smeared edge.
- **The full set on CI,** against the baseline of `main`: `register-columns` 11.82% to 3.65% (native Tesseract
  3.91%), `register` 4.15% to 3.57%, `letters` 6.54% to 6.52%, `typescripts` 7.90% to 7.95%, the other 21
  categories the same. All 549 pages: 1.12% to 0.82%.
- **Writing lost:** every reading kept on these pages, and on the full `letters` and `typescripts`, missed fewer
  marks than the first. One Otsu reading on the way there, of a `register` page, missed 21 more (51 against
  30), near the limit of 25; the block after it missed 2.
- **Words in order** between the two Otsu readings: 0.95-1.00 on pages of one column, 0.45-0.54 on two.
- **Empty lines:** 16-35 on `register-columns`, 4-20 on `register`, 22 on the scan's smeared page and 5 at
  most on its others, 7 at most on four pages each of the other categories.

## Tried and rejected

- **Reading again from 4 empty lines**, without counting what was missed. `register` came to 2.89%, but two
  more pages of the register scan, which read well already, would have been read again: about 46% more time
  than one reading a page, against 19%.
- **Not asking for half the empty lines.** One Chinese page and one letter read slightly worse.
- **Comparing the block with the first reading**, as ADR 65 did. Where the first reading is poor, too few of
  its words match the right ones.

## Consequences

- Such a page takes two or three readings. In two columns of small print that can be every page: about 22
  seconds a page on that server instead of 7-8.
- Two smeared `register` pages are still read once: they have 7 and 8 empty lines and too little missed.
- ADR 65 asked a second reading to leave at most half of the missed marks unread. That is no longer asked, only
  that it does not miss clearly more: a page read for its empty lines may have missed nothing.
- A page with a small part in columns, under about a tenth of its words out of order, can still have that part
  read straight across.
- The limits were chosen on the pages they were measured on.
- Why Sauvola breaks up this layout, and not that of `two-column`, is not known.
- Tests: `packages/core/test/missed-lines.test.ts`.
