# 57. Faint ink is read on a second look, pages of a few words are tried turned, unread pages are flagged

Date: 2026-12-24 - Status: accepted - Builds on ADR 7, 16, 44 and 52

## Context

Three kinds of page came out wrong without anything saying so:

- **Faint print read as a blank page.** Tesseract tells ink from the paper around it (Sauvola, ADR 52)
  with its own setting, k = 0.34: ink has to be darker than about 0.7 of the paper's grey. Print
  lighter than that (grey 188 on white, 175 on grey paper with grain: a light copy, a worn ribbon,
  pencil) is all paper to it, and the page has no words. Blank pages are left out of the pages worth
  checking (ADR 44), so nothing pointed at it.
- **A page of a few words fed sideways or upside down kept its junk.** ADR 7 tries the quarter turns only
  from 20 words up. A title page, a divider or a caption read upside down has the words it should have
  (14 of 14, 5 of 5, 1 of 1), all wrong, at a confidence of 0 to 60.
- **Any page that read as empty counted as blank**, whatever was on it: print too faint to read,
  handwriting, a page nothing above caught.

## Decision

All in `recognize` (`packages/core/src/engine/tesseract.ts`), with no new controls.

- **A second reading for faint ink.** A page with fewer than 3 words after the readings of ADR 6 and 16
  is read once more with `thresholding_kfactor` 0.1 instead of 0.34: ink from about 0.9 of the paper's
  grey. It is turned as the reading before it was (by Tesseract's own measurement, or by ours if ADR 16
  found a tilt). The setting is put back after that one reading, and is now also set when a worker
  starts, so its value is the code's and not only Tesseract's default. Nothing in the image changes:
  the threshold is Tesseract's own, and local, so uneven light and dark edges don't matter.
- **Only pages with writing on them.** `marksOfWriting` (`clean.ts`) counts ink blobs the size of
  letters or words: 0.03 to 0.5 inches tall, at most 2.5 wide, a tenth (and at least 24 greys) darker
  than the paper around them. The paper's grey is the middle grey of each quarter-inch tile,
  interpolated between the tiles' middles, so a smooth shadow has no edge. The second reading needs 20
  marks, about four words. Blank pages have fewer and pay only for the counting.
- **Kept like ADR 16's reading, and only if it accounts for the page.** The second reading replaces the
  first if it has more words, Tesseract trusts it at 50 or more, and it has at least 0.4 characters
  for each mark. The last rule is new: from a photo, or from print showing through the paper, the
  second reading brings back two to eleven short "words" that Tesseract trusts at 53 to 89, as much
  as real ones.
- **`unreadInk`.** A page with those 20 marks on which no reading found a word, and whose ink falls
  into rows as lines of text do (the confidence of ADR 16's tilt measurement, 25 or more), carries
  `unreadInk: true` (`Recognition`, `PageResult`, `OcrResult.pages`). The rows are what keep most
  pictures out: a photo has hundreds of such marks. The summary still counts the page with the pages
  without text (`emptyPages`, the chart's "No text found" bars), and lists it as worth checking: in
  the card's line ("worth checking: page 3 (no text found, but not blank)"), in "Check 3 pages"
  (`checkPlan`), in the Confidence tile's count, in the chart's readout and in the comparison's label.
  The card's "(2 blank pages)" and the Pages tile's "2 blank" count only the other pages without text;
  the tile says "1 without text" for these.
- **Pages of a few words are tried turned too.** The 20-word floor of ADR 7 is gone: a page with a
  confidence under 50 and at least one word is read in each quarter turn as before. For a page of fewer
  than 20 words the turned reading is kept only if Tesseract trusts it at 50 or more, not merely more
  than the first: a few junk words from a picture read as junk in every turn, some a little less so.
- **A turn in which nothing is read is not a better one.** Tesseract gives a reading without words a
  confidence too (95). Such a quick reading no longer wins the choice of turn, and such a turned
  reading no longer replaces the first. Before, on a page of 20 junk words, it could.
- **Two benchmark categories**, defined as corpus v1.4, additive as the earlier ones (categories.ts):
  `faint` (12 pages, grey 200 print on white, otherwise as `scan-200`) and `turned-short` (12 pages of
  12 words at 16 pt, turned 90, 180 and 270 degrees in turn with no `/Rotate`). The generator takes
  three new settings for them (`ink`, `words`, `turned`); earlier categories are generated exactly
  as before. **They are defined and measured here, not yet published**: their PDFs are not in the
  `bench-corpus-v1` release, so they are not in `corpus-v1.json`, have no ground truth in
  `tools/bench/truth/` and no baseline, and the gate does not run them. Publishing is a maintainer's
  step (Consequences).
- `PIPELINE_VERSION` is 11: pages carry `unreadInk`, and saved pages that read as empty are read again.

## Measured

Everything here was measured on one Linux arm64 server with 2 cores, on 2026-12-24. Nothing was
measured on macOS or on CI's x64 runners, and no real scan of faint or turned pages was read: every
page below is synthetic, or a stock photo.

**Benchmark, quick set**, the real pipeline in the pinned Chromium (159.0.8154.6, SIMD core), once
with the code before this change and once with it, the two new categories generated on this machine:

| Category                    | Pages | Before | Now   |
| --------------------------- | ----- | ------ | ----- |
| `faint`                     | 4     | 100%   | 0.08% |
| `turned-short`              | 4     | 63.31% | 0%    |
| The 21 published categories | 84    | -      | same  |

The 21 published categories score the same in every field (OCR and copy-paste, characters and
words). Their pages have hundreds of words read at a high confidence, so none takes a new path.
Copy-paste scores 0.09% on `faint` and 0% on `turned-short`. `arabic` reads 2.91% on this machine
before and after, against 2.72% in `baseline-pr-linux.json`, which CI's x64 runners made: the
committed gate fails here on that alone, with or without this change (ADR 3). CI's own gate has not
run on this change.

**Old against new on the same images**, in Node: tesseract.js 7 with the app's settings, each page
cleaned by `cleanForReading`, then read by `recognize` as it was and as it is now. 190 pages drawn
with the benchmark's fonts and text at 200 dpi (some at 100, 150 and 300).

- **Faint print**, 28 pages the old code read as empty (one as a page number only): grey 188 to 230 on
  white, 175 to 220 on grey paper with grain, at 300 dpi, with specks, a dark scanner edge, a dark
  logo, a page number in black, uneven light, yellowed paper, two lines, a title, a full page, and
  tilted 2 and 9 degrees. **24 now read, at 0 to 0.28% character errors.** The four that don't: grey
  230 on white (no marks: fainter than a tenth of the paper), grey 220 on grey paper (read twice,
  nothing found, flagged), a single faint word (9 marks, under the 20), and a faint page upside down
  (no words either time, so never tried turned; flagged). Four controls (dark print, grey 150 and
  175 on white, dark print tilted 9 degrees) read as before, with as many readings.
- **A gap this does not close**: 9 pt sans-serif print at grey 180 read as 7 of its 258 words, at a
  confidence of 91. That is 3 words or more, so there is no second reading, and nothing flags it.
- **Short pages needing a turn**, 46 that the old code left as junk: titles and captions of 1 to 16
  words in two faces, turned 180 and 270 degrees, at 200 and 300 dpi, and captions under a photo.
  **43 now read turned**, 42 without an error and one caption at 11%. Two (four words in a
  sans-serif face) read at a confidence of 52, over the 50 that starts the check, and stay as they
  were, listed as low on confidence. One caption under a photo read as no words at all, so nothing
  is tried, and it is not flagged. The 22 pages whose text runs top to bottom Tesseract reads by
  itself, as before (ADR 7), and the two of 45 words were already turned.
- **Short pages the right way up**, 40: titles and lines of 1 to 37 words, page numbers, a date and a
  reference, capitals, 7 pt print, noisy, blurred and 100 dpi pages, a small table, scattered labels,
  captions under photos. **Every one reads the same text, in the same number of readings.**
- **Pages without text**, 47. The text is the same on all 47. 22 without print (white, grain, specks,
  print showing through at up to 0.9 of the paper's grey, shadows from the top and along both edges,
  light falling off down the page, dark edges, punch holes, stains, a fold, ruled and squared paper,
  form boxes, hatching, a line drawing) have under 20 marks: no second reading, not flagged. 18 of 20
  photo pages (12 stock photos full-page, 4 of them in grey, 4 inset) get the second reading; it
  finds 0 to 3 words, none kept, and **none is flagged**: their rows measure 23.6 at most, against the
  25 that flags. Four pages with the other side showing through darker than that (0.87 of the
  paper's grey and darker) get the second reading and are flagged. A scribble like handwriting, read
  as 19 junk words at 25, and a photo read as 3 at 35 are now tried turned (five and seven more
  readings) and stay as they were.
- **What the second reading brings back from pages without print**, 28 more pages of mirrored print
  showing through at seven strengths: whole pages of mirrored "words" at a confidence of 36 to 48,
  under the 50 it takes to be kept; and 2 to 11 short ones at 53 to 91, which come to at most 0.31
  characters a mark where there are 20 marks or more.
- **Characters to a mark in print**, counted on the benchmark's own text and fonts, not read: English
  1.02 to 1.07, Hindi 3.2, Urdu 1.11 to 1.18, Arabic 1.26 to 1.74, Chinese 0.52 to 0.65. So 0.4 sits
  between the 0.31 of junk and the 0.52 of Chinese, with little room either side.

**Short pages in the app itself**, Chromium, one file of 80 pages made as the end-to-end tests make
them: ten titles of 1 to 14 words, in a serif and a sans-serif face at 16 pt and 200 dpi, each the
right way up and turned 90, 180 and 270 degrees. Of the 40 that need a turn, **38 are read turned**,
at a confidence of 94 to 96. Two stay as junk: six words in the serif face upside down, read at 60,
and eight in the sans-serif face, at 52. The 20 the right way up and the 20 whose text runs top to
bottom read as before, at 94 to 96.

**Cost.** Counting marks took 60 to 300 ms a page in Node (200 and 300 dpi). A blank page costs that;
a page that read as empty with marks on it, one more recognition; a turned page of a few words, four
quick readings and one in full, six in all. Pages a minute were not measured cleanly: the benchmark
runs shared the two cores with other measurements.

## Tried and rejected

- **Stretching the contrast of Tesseract's copy** (the paper's grey to white, the ink's to black),
  which is what this change set out to do. It reads the plain cases, but it also stretches the paper's
  grain, which Sauvola then takes for ink, and one stretch for the whole page fails where the light or
  the paper isn't even. Same pages, character errors, stretched against k = 0.1: grey 200 on grey
  paper with grain 1.81% against 0%, grey 210 there 21.45% against 0.09%, grey 188 under uneven light
  47.85% against 0.09%, and with a dark scanner edge 100% (the edge sets the stretch) against 0%. It
  was better only on grey 230 on clean white (0.18% against unread), which paper grain rules out on a
  real scan.
- **k = 0.2 for the second reading.** Reads grey 200 on white and 188 on grey paper, not 210 on white,
  200 on grey paper or 200 under uneven light, which 0.1 reads.
- **k = 0.1 for every page.** Paper grain and show-through come that close to the paper too; ADR 52's
  benchmark was measured at 0.34.
- **The second reading for every page that read as empty.** Blank pages are the common case: a count
  of marks (60 to 300 ms a page in Node) instead of a recognition.
- **Rows of ink alone as the sign of writing** (the confidence of ADR 16's tilt measurement), instead
  of marks. It is 19 to 162 on faint print, but also 53 to 143 on blank pages with print showing
  through faintly, 601 on a blank page with a dark top edge, 851 on one with a fold and 1446 on ruled
  paper, and 2.8 on a faint page with a dark logo. So marks decide whether a page is read again, and
  rows only whether an unread one is flagged.
- **Flagging every unread page with marks.** 18 of the 20 photo pages were flagged.
- **0.25 characters a mark.** A blank page with print showing through at 0.87 of the paper's grey kept
  11 junk "words" at 89 (0.31 a mark).
- **One grey for the whole page's paper** when counting marks (the page's median). A blank page lit
  unevenly had 1081 marks and one with a soft shadow down the spine up to 136, all from the ragged
  edge where the paper's grey crosses the threshold. Tile by tile without interpolating: up to 669.
  Interpolated, with the paper's grey continued to the page's edges: 0 on all 38 shadows tried.
- **A higher confidence threshold for short pages.** About one short page in twenty read upside down
  at 50 or more (52, 52, 52 and 60 on 86 pages), so the check never starts. The right way up, short
  pages read at 81 to 96, a page number at 66. A threshold between the two would have nothing but
  these few synthetic pages behind it: ADR 7's 50 comes from 40 real scans, full pages, the lowest
  at 60, and a short page turned by mistake (a page number that reads as well upside down) is worse
  than one left alone. Left for real scans to decide.

## Consequences

- A page of faint print that used to come out as a blank page is read, down to print about a tenth
  darker than its paper; a page of a few words fed sideways or upside down is read turned.
- Not every one: about one short page in twenty read upside down at a confidence of 50 or more and
  stays junk. At 52 it is listed as low on confidence; at 60 nothing points at it.
- A page nothing was read on is said to be worth checking when it has marks in rows. That is faint
  print too faint to read and a faint page fed upside down, but also the other side of a thin sheet
  showing through strongly. A page of handwriting Tesseract reads as junk words is not flagged by
  this: it has text, and is listed as low on confidence as before.
- Photos are a near miss, not a solved case: their rows reached 23.6 where 25 flags, on 20 pages from
  12 stock photos. A file of pictures may get pages flagged. Not measured: real scans of photos,
  drawings, maps, music, tables without text.
- A short page of faint print under 20 marks (a word, a page number) is still read as blank and not
  flagged; so is unreadable faint print in fewer than about two lines, whose rows are too weak.
- Junk can be kept from a page whose only ink is show-through just dark enough to count as marks:
  with 14 marks the second reading gave 21 "words" at 86. Such a page stops at the 20 marks today;
  one with a few more would pass every rule. Not seen on the pages tried, not ruled out.
- The 0.4 characters a mark was set on Latin print and checked against counts for the other scripts,
  not against readings: no faint page in Hindi, Arabic, Urdu or Chinese was read. Vertical text and
  scripts with many strokes a character (Japanese, Korean, Traditional Chinese) may fall under it,
  and then a faint page in them stays unread and is flagged.
- A faint page takes a second recognition, a blank one a count of its marks, a picture page one more
  recognition, a page of a few junk words up to five more. Files of mostly pictures read slower.
- `OcrResult.pages[].unreadInk`, `PageResult.unreadInk` and `Recognition.unreadInk` are new;
  `emptyPages` still counts those pages. `Summary.unreadPages` is new in the web app.
- `PIPELINE_VERSION` is 11: jobs saved before this change are read again, not resumed.
- **To publish the two categories** (a maintainer, with the pinned Chromium): run
  `BENCH_ONLY=faint,turned-short pnpm bench:generate`, which writes their PDFs, their ground truth and
  their entries in `corpus-v1.json`; `node tools/bench/publish.ts` uploads the four new files to the
  `bench-corpus-v1` release; then refresh the four baselines and `BENCHMARK.md` as its "Regression
  gate" section says, and commit all of it together. Until then the gate does not cover this change's
  two cases, only that the earlier categories don't get worse.
- Not done here: README's and BENCHMARK.md's tables have no row for the two categories.
- Tests: `packages/core/test/faint.test.ts`, `clean.test.ts` (`marksOfWriting`),
  `orientation.test.ts`, `skew.test.ts`, `apps/web/test/summary.test.ts`, and one end-to-end test
  in `e2e/ocr.spec.ts` (a short upside-down page and a faint page).
