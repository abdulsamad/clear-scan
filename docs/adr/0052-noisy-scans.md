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
    resolutions, are painted over with the lighter pixel beside each run of them. Ink is what is darker
    than Otsu's split of the page's greys.
  - **Dots stay**: near the text (within half its letters' height of a larger blob), a blob is a speck
    only if it is also at most 0.35 of the text's stroke width squared. The stroke width is the median
    run of the larger blobs, the letters' height their median height. A full stop, the dot of an i and
    the dots of Devanagari and Arabic are about a stroke wide and high, whatever the page's dpi says;
    by the dpi alone they were lost in small print, and in images that claim more dpi than they have
    (an image with no believable dpi is taken as 300, ADR 50).
  - **Broken strokes**: on a black-and-white page, gaps of one pixel in strokes are closed (2 x 2
    closing). A page is black and white when it has at most 0.05 greys between 32 and 223 per black
    pixel: as drawn by pdf.js in Chrome, the reports' 1-bit scans have none, grey scans 0.56 or more,
    as every stroke has a soft edge. Counted against the ink, not the page, so a nearly empty grey page
    isn't taken for black and white. On grey pages faint ink stays light grey, which Tesseract still
    reads, so nothing is closed.
  - Runs, not a label per pixel, joined with union-find; it yields to the browser every 256 rows or
    4096 runs, as `skew.ts` does, and stops there on Cancel. A page with more than one ink run per 10
    pixels is not print (a halftone, pure noise; text pages have under one per 20) and is left as it
    is, which also bounds the memory. Cleaning only helps reading, so a page it fails on (out of memory)
    is read uncleaned rather than failed.

- **Sauvola**: Tesseract tells ink from paper by the paper around each pixel (`thresholding_method` 2)
  instead of one grey for the page. In a shadow the paper is darker than that one grey, and the text
  there was read as a dark smudge or not at all. ADR 38 found Sauvola didn't help, on pages that were
  evenly lit; on the photos, natively, it takes 21.9% errors to 0.01%.

## Measured

Full set on macOS, character error rate. The new categories, before this change and after:

| Category      | Pages | Before | Now   | Native `tesseract`, same images and model |
| ------------- | ----- | ------ | ----- | ----------------------------------------- |
| `typescripts` | 21    | 16.96% | 7.93% | 17.30%                                    |
| `letters`     | 9     | 23.08% | 6.57% | 23.79%                                    |
| `photo`       | 20    | 15.93% | 0.06% | 15.90%                                    |
| `bitonal`     | 20    | 0.64%  | 0.10% | 0.64%                                     |

The letters' 23.08% before was scored against a truth since corrected on one page (natively that
correction took them from 23.87% to 23.79%).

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
| `chinese`         | 12    | 4.92%  | 4.44%  |
| `historical-1827` | 15    | 0.78%  | 0.70%  |

All 501 pages: 0.63% (native 3.18%); the 431 pages before were 1.15%. No category reads worse; in the
quick set `clean` went from 0 to 0.02%, within the gate's 0.1 points. The synthetic scans gain most:
their noise is specks, and removing them is most of the gain (natively, on the first four `scan-200`
pages, from 0.67% to 0.07%; the native column, uncleaned, is still 0.35-0.6% on most). Copy-paste
scores the same as the OCR in every category.

On Linux (CI, native `tesseract` 5.5.0) the full set gives `typescripts` 8.20%, `letters` 6.63%,
`photo` 0.08% and `bitonal` 0.33%, against native 17.62%, 24.59%, 18.85% and 0.83%; all 501 pages
0.70%, where the 431 before were 1.32%. No category reads worse there either: `clean` went from 0.04%
to 0.05%, and in the quick set `clean` and Chinese rose by 0.02 and 0.04 points, within the gate.

Dots, natively on pages cleaned in Node, Sauvola on: the quick set's `small-print`, Hindi, Arabic,
`scan-200` and Urdu pages shrunk to 57% at the same dpi (8 pt print as 4.5 pt), and `scan-200`, Hindi
and the letters shrunk to 68%, 68% and 45% but said to be 300 dpi:

| Pages                                                           | Uncleaned                              | Speck size by dpi alone                | Now                                    |
| --------------------------------------------------------------- | -------------------------------------- | -------------------------------------- | -------------------------------------- |
| Small print: `small-print` / `scan-200` / Hindi / Arabic / Urdu | 0.84% / 0.45% / 0.81% / 3.16% / 23.31% | 1.56% / 0.48% / 0.81% / 3.97% / 21.21% | 0.40% / 0.11% / 0.35% / 2.38% / 20.99% |
| Dpi overstated: `scan-200` / Hindi / letters                    | 0.33% / 0.94% / 6.57%                  | 1.27% / 1.05% / 7.22%                  | 0.15% / 0.30% / 7.24%                  |

On the bench's own pages (natively, the quick set) the two read within 0.05 points of each other,
except the typewritten reports, 8.91% then 8.30% now (all 21), and Chinese, 4.33% then 4.43% (see
Consequences). The letters said to be 300 dpi at 135 still read worse cleaned than not, as they did by
the dpi alone.

Speed, as CPU time: timings of the same code differ by about 10% from run to run (on Linux CI the
full set ran 6% faster after this change and the quick set 12% slower), more than this change costs,
and the pages a minute in the macOS baselines were recorded with other work on the machine. Sauvola
adds 6% to native Tesseract's work (1.16 to 1.23 s of CPU a page, 24 quick-set pages). Cleaning takes
50 ms of CPU a page in Node (123 ms the most, 68 pages), about 4% of native Tesseract's time, less of
the browser's slower one. So at most about 10% more work a page; back to back on six categories the
first version read 0-10% fewer pages a minute, 4% over all. The cleaning runs on the main thread,
between rendering pages; Sauvola runs in the Tesseract workers.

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
- **The speck size from the dpi alone** (this ADR's first version): dots lost, above.
- **The stroke-width limit everywhere**, not only near the text: the same on dots, but the reports
  8.64% against 8.30%; their specks away from the text are larger than their strokes allow.
- **Painting a speck's soft edge too** (the pixels around it lighter than ink but darker than the
  paper, which Sauvola can still take for ink): the letters 6.75% against 6.52%, the 1827 book 0.36%
  against 0.34%.

## Consequences

- README, the FAQ and BENCHMARK.md give the new numbers, and README's limitations say how much poor
  real scans still lose.
- The corpus is 50 MB larger (four categories and their quick-set files, published to the
  `bench-corpus-v1` release). The quick set grows by 16 pages.
- Away from the text, a mark of 4 pixels or less at 200 dpi is gone from what Tesseract sees; near it,
  only a mark small for its strokes. Where the dpi a page claims is far above its real resolution,
  cleaning still costs a little on some pages (the letters above).
- Chinese reads a little worse than with the speck size by dpi alone (natively 4.43% against 4.33% on
  its quick pages): its strokes are as thin as the reports', so specks near it are judged by them, and
  on its synthetic pages specks are near text almost everywhere. Letting larger specks go near the text
  (0.5 of the stroke squared) would cost the reports more (8.78% against 8.30%).
- White text on a dark ground: the dark holes of small letters (an e, an o) are blobs like specks, and
  can be filled.
- `PIPELINE_VERSION` is 10: jobs saved before this change are read again, not resumed.
- Sauvola is on for every page, also evenly lit ones; `clean` reads the same as before (0.04%).
- Not measured yet: real phone photos (the category is synthetic), colour scans with coloured paper or
  highlighter, and scans in the other scripts.
- Tests: `packages/core/test/clean.test.ts`, `packages/core/test/pipeline.test.ts` (cleaning runs, is
  skipped on failure, stops on Cancel), `tools/bench/wikitext.test.ts`.
