# 52. Specks are cleaned from Tesseract's copy, and ink is told from paper locally

Date: 2026-12-10 - Status: accepted

## Context

The benchmark's real pages were one clean book scan. Scans people actually convert are often worse:
office copies saved in a scanner's black-and-white (1-bit) mode, speckled and with strokes broken
apart; greyscale archive scans with stains; photos of pages taken with a phone, lit unevenly. None of
these were measured, and ClearScan handed Tesseract each page as drawn (ADR 38), which splits ink from
paper with one grey for the whole page (Otsu).

Measured with the native `tesseract` tool first, on real scans: typewritten accident reports read at
17% character errors; removing specks alone took that to 9.5%, and closing broken strokes as well to
6.9%. Tesseract reads a speck as a stray character, and on a speckled page its layout analysis breaks
the text into fragments and drops whole lines.

## Decision

- **Four categories**, added to corpus v1 as the languages were (v1.3, additive: earlier categories
  and their files are unchanged):
  - `typescripts` (real): 21 pages of seven Civil Aeronautics Board accident reports (US government
    works, public domain), 200 dpi 1-bit scans as published on Wikimedia Commons, copied into the PDF
    untouched. Three pages of each report, a quarter, half and three quarters of the way through its
    plain-text pages, in turn, so the quick set has four reports.
  - `letters` (real): 9 typed letters by US federal officials from the Roosevelt papers (US National
    Archives), 300 dpi greyscale JPEGs: every validated one-page letter of the set with at least 600
    characters and nothing redacted, struck through or set as a table. Two letters by British diplomats
    in the set are left out: whether they are free to republish is not clear.
  - `photo` (synthetic): pages lit like a phone photo of a page: light falling off across the page, a
    soft shadow from a corner, a warm tint and sensor grain.
  - `bitonal` (synthetic): 8 pt print at 200 dpi saved in 1 bit, the hardest case for the stroke
    closing below: it must not join small letters.

  The real pages' transcriptions are Wikisource-validated (two proofreaders), each pinned to the
  revision it was checked at (`?oldid=` in the truth's `sources`), and converted by
  `tools/bench/wikitext.ts` (unit-tested). Text the page shows but the transcription leaves out is left
  out of the truth too: signatures and handwritten notes. They are still on the page, so part of the
  letters' error rate is ink no OCR should read as text.

- **Cleaning** (`packages/core/src/clean.ts`), on the image Tesseract reads, after rendering and
  before `recognize()` (so its retries, ADR 7 and 16, read the cleaned copy too). The page in the output
  keeps its own pixels.
  - **Specks**: ink blobs (8-connected) of at most 4 pixels at 200 dpi, scaled by area at other
    resolutions, are painted over with the lighter pixel beside each run of them; the dot of an i in 8 pt
    print is larger. Ink is what is darker than Otsu's split of the page's greys.
  - **Broken strokes**: on a black-and-white page, gaps of one pixel in strokes are closed (2 x 2
    closing). A page is black and white when at most 0.5% of its pixels are greys between 32 and 223:
    as drawn by pdf.js in Chrome, the reports' 1-bit scans have none, the letters 86%. On grey pages faint ink stays light grey, which Tesseract
    still reads, so nothing is closed.
  - Runs, not a label per pixel, joined with union-find; it yields to the browser every 256 rows, as
    `skew.ts` does. A letter-size page at 300 dpi takes about 0.15 s in Node.

- **Sauvola**: Tesseract tells ink from paper by the paper around each pixel (`thresholding_method` 2)
  instead of one grey for the page. In a shadow the paper is darker than that one grey, and the text
  there was read as a dark smudge or not at all. ADR 38 found Sauvola didn't help, on pages that were
  evenly lit; on the photos, natively, it takes 21.9% errors to 0.01%.

## Measured

Full set on macOS, character error rate. The new categories, before this change and after:

| Category      | Pages | Before | Now   | Native `tesseract`, same images and model |
| ------------- | ----- | ------ | ----- | ----------------------------------------- |
| `typescripts` | 21    | 16.96% | 8.20% | 17.30%                                    |
| `letters`     | 9     | 23.08% | 6.63% | 23.87%                                    |
| `photo`       | 20    | 15.93% | 0.06% | 15.90%                                    |
| `bitonal`     | 20    | 0.64%  | 0.16% | 0.64%                                     |

The earlier categories, against their baseline:

| Category          | Pages | Before | Now    |
| ----------------- | ----- | ------ | ------ |
| `clean`           | 40    | 0.04%  | 0.04%  |
| `scan-200`        | 40    | 0.54%  | 0.04%  |
| `lowres-150`      | 40    | 0.61%  | 0.06%  |
| `noisy`           | 40    | 3.47%  | 0.06%  |
| `skewed`          | 40    | 0.31%  | 0.03%  |
| `small-print`     | 40    | 0.60%  | 0.05%  |
| `two-column`      | 40    | 0.54%  | 0.04%  |
| `rotated`         | 40    | 0.54%  | 0.04%  |
| `french`          | 12    | 0.36%  | 0.07%  |
| `german`          | 12    | 0.47%  | 0.02%  |
| `spanish`         | 12    | 0.36%  | 0.04%  |
| `portuguese`      | 12    | 0.46%  | 0.05%  |
| `hindi`           | 12    | 1.22%  | 0.23%  |
| `urdu`            | 12    | 22.04% | 21.90% |
| `arabic`          | 12    | 3.77%  | 2.60%  |
| `chinese`         | 12    | 4.92%  | 4.38%  |
| `historical-1827` | 15    | 0.78%  | 0.70%  |

All 501 pages: 0.64% (native 3.18%); the 431 pages before were 1.15%. No category reads worse; in the
quick set `clean` went from 0 to 0.02%, within the gate's 0.1 points. The synthetic scans gain most:
their noise is specks, and removing them is most of the gain (natively, on the first four `scan-200`
pages, from 0.67% to 0.07%; the native column, uncleaned, is still 0.35-0.6% on most). Copy-paste scores the same as the OCR in every category.

On Linux (CI, native `tesseract` 5.5.0) the full set gives `typescripts` 8.20%, `letters` 6.63%,
`photo` 0.08% and `bitonal` 0.33%, against native 17.62%, 24.59%, 18.85% and 0.83%; all 501 pages
0.70%, where the 431 before were 1.32%. No category reads worse there either: `clean` went from 0.04%
to 0.05%, and in the quick set `clean` and Chinese rose by 0.02 and 0.04 points, within the gate.

Speed, timed back to back on six categories (clean, scan-200, lowres-150, small-print, Hindi, Arabic):
0-10% fewer pages a minute, 4% over all their pages. The cleaning runs on the main thread, between
rendering pages; Sauvola runs in the Tesseract workers.

## Tried and rejected

Measured with the native tool on the same images unless noted:

- **A median filter** (3 x 3), the usual despeckling: one report went from 15.8% to 29.7%. It removes
  specks, but thin typewritten strokes with them.
- **Closing on its own**: 10.3% on 26 report pages, against 9.5% for specks alone and 6.9% for both.
- **Making grey pages black and white** before reading (with specks removed): the letters went from
  13.7% (grey, specks removed) to 15.0% on 8 letters, 16.3% with gaps closed too.
- **Reading both copies and keeping the one Tesseract is more confident about**: worse than always
  cleaning, and every page read twice.
- **Levelling the paper ourselves** (dividing each pixel by the brightest grey near it, about 100 lines):
  as good as Sauvola on photos (0.05% against 0.06%), worse on the letters (9.6% against 6.6% on the
  11 letters first chosen, through ClearScan). Tesseract's own option does it with one setting.
- **Tesseract's adaptive Otsu** (`thresholding_method` 1): letters 43%, the 1827 book 7.8% (from 0.4%).

## Consequences

- README, the FAQ and BENCHMARK.md give the new numbers, and README's limitations say how much poor
  real scans still lose.
- The corpus is 50 MB larger (four categories and their quick-set files, published to the
  `bench-corpus-v1` release). The quick set grows by 16 pages.
- A mark of 4 pixels or less at 200 dpi is gone from what Tesseract sees. Full stops and the dots of
  i's in 8 pt print at 200 dpi are larger (`bitonal` and `small-print` measure that); in smaller print
  at that resolution some could be lost.
- Sauvola is on for every page, also evenly lit ones; `clean` reads the same as before (0.04%).
- Not measured yet: real phone photos (the category is synthetic), colour scans with coloured paper or
  highlighter, and scans in the other scripts.
- Tests: `packages/core/test/clean.test.ts`, `tools/bench/wikitext.test.ts`.
