# 38. Scans are read at their own resolution, not always 300 dpi

Date: 2026-12-03 - Status: accepted

## Context

Every page was drawn at 300 dpi for Tesseract. Most scans are coarser (office scanners default to 200
dpi), so pdf.js first enlarged them about 1.5 times. How it enlarges depends on the screen: it smooths
an image only when the enlargement is under `devicePixelRatio` x 1.33, or when the image asks for it
(`/Interpolate`). So the same page reached Tesseract blocky on a 1x screen and smoothed on a Retina
one, or after a browser zoom, and `render()` has no option to choose. Both read worse than the scan's
own pixels: blocky letters have uneven strokes, and smoothing turns specks of noise into soft blobs
that Tesseract reads as stray characters, or that make it take a whole page for a picture.

Measured with the app's engine settings on the benchmark's quick set (4 pages a category, scored
with `tools/bench/score.ts`), character error rates:

| Category                         | 300 dpi, blocky (1x) | 300 dpi, smoothed (2x) | Own resolution |
| -------------------------------- | -------------------- | ---------------------- | -------------- |
| `scan-200`, office scan          | 2.63%                | 7.99%                  | 0.66%          |
| `lowres-150`                     | 4.75%                | 5.00%                  | 0.68%          |
| `noisy`, 2% specks and blur      | 11.76%               | 100% (read as empty)   | 3.62%          |
| `skewed`                         | 2.06%                | 1.82%                  | 0.34%          |
| `small-print`, 8 pt at 200 dpi   | 1.56%                | 4.19%                  | 0.59%          |
| All 11 categories of 150-200 dpi | 2.88%                | 12.74%                 | 0.74%          |

The benchmark runs at 1x, so it had only ever measured the blocky column. On a real 205 dpi scan of
7 pt print whose images ask to be smoothed, a hand-checked page went from 19 character errors to 13,
and the whole file read about a fifth faster. Reading at 400 dpi, the larger `tessdata_best` model and
Tesseract's other ways of separating ink from paper (Sauvola, adaptive Otsu) did not help here.
On speckled and unevenly lit pages Sauvola did ([ADR 52](0052-noisy-scans.md), 2026-12-10), and
ClearScan has used it since.

Very coarse scans are the exception: their letters are too small to read as they are. A 75 dpi page
read at its own resolution had 1.18% errors, doubled to 150 dpi 0.19%; a 100 dpi page 0.17%, doubled
to 200 dpi 0.07%.

## Decision

- `analysePage` (`packages/core/src/classify.ts`), which already follows every image the page paints,
  also gives the page's **scan resolution** (`scanDpi`): pixels per inch of the page as drawn, along
  each image's finer axis, of the finest image covering at least a quarter of the page. The finest and
  not the largest, because compressed scans (MRC) lay a coarse colour background under a fine mask of
  their text. Images are followed through forms and annotation appearances, with their matrices. Pages
  with no such image have none, and neither do pages that already have real text (read only when OCR
  is forced): their text is drawn, and a photo on them says nothing about how it reads best.
- `readingDpi` (`packages/core/src/render.ts`) turns it into the resolution the page is read at: the
  scan's own, to the fraction, so its pixels land on the canvas one for one. Coarser than 150 dpi, it
  is enlarged by the smallest whole factor that reaches 150 (75 to 150, 100 to 200, 140 to 280). Pages
  without a scan, scans of 300 dpi or finer, and images of 72 dpi or less stretched over the page (a
  background, not a scan) are read at 300 dpi as before, and the pixel and side caps still apply.
- Every page is analysed, also when OCR is forced, so forced pages are read at the same resolution.
- `PIPELINE_VERSION` is 9: results saved at 300 dpi are read again.

## Consequences

- Most scans are no longer resampled at all, so what Tesseract reads no longer depends on the screen
  or zoom. Differences between browsers' image drawing (ADR 3) shrink to the rare enlarged scan.
- Scans below 300 dpi take fewer pixels: less memory per page and faster reading.
- Forced OCR costs one operator list per page more (tens of milliseconds, against seconds of OCR).
- The quarter-turn check for pages that read badly (ADR 7) halves images only from 225 dpi, so a 200
  dpi page is checked at 200 dpi rather than 150: slower for the few pages that get that check.
- Scans finer than 300 dpi are still drawn down to 300; not measured here.
- A scan lands pixel for pixel only when it starts on a whole pixel of the canvas. A page cropped by a
  fraction of a scan pixel, or a scan placed off the page's grid (an A4 scan centred on Letter), is
  still resampled, though no worse than at 300 dpi before. Shifting the drawing by that fraction would
  fix it; not done.
- Image coverage is now measured against the page in its own units (`page.view`), so on pages with
  `/UserUnit` it is no longer understated by that unit squared, which can change whether such a page
  has real text. `PIPELINE_VERSION` 9 covers it.
