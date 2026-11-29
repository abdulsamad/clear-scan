# 6. Automatic deskew: read a straightened copy, turn the text layer back - GO

Date: 2026-11-27, decided 2026-11-29 - Status: accepted - Spike: `tools/spikes/skew.spike.ts`

## Measured (spike, 2026-11-27)

Synthetic 300 dpi pages with light noise, 3 pages per angle. Character error rate:

| Tilt  | Without | With rotateAuto | Detected angle |
| ----- | ------- | --------------- | -------------- |
| 0 deg | 0.55%   | 0.55%           | 0              |
| 1 deg | 0.66%   | 0.73%           | -1.0           |
| 2 deg | 0.80%   | 0.51%           | -2.0           |
| 3 deg | 1.09%   | 0.73%           | -3.0           |
| 5 deg | 2.55%   | 0.51%           | -5.0           |

Angle detection is exact (within 0.05 deg). The accuracy gain only clears 1 point at around 5 deg.

## First decision (2026-11-27): defer

The gain for typical scans (0-3 deg) is under 0.4 points, and using it means re-positioning the
text layer, because Tesseract builds the layer against the straightened image. Revisit once the M2
benchmark has a skewed-scan category; a gated version (only when the detected tilt is 3 deg or more)
is the likely shape.

## Update (same day): revisit

This spike ran while the pipeline used Tesseract's single-block mode (PSM 6). After switching to automatic
layout (PSM 3, ADR 10), the benchmark's `skewed` category (up to 3 deg) has a 19.8% character error rate
against 2-5% elsewhere, so deskew is now likely worth its cost. Re-measure with the benchmark before deciding.

## Decision (2026-11-29): deskew every page, ungated

**Recognition** (`engine/tesseract.ts`) passes Tesseract.js's `rotateAuto`. Tesseract measures the text's
tilt while finding lines - layout analysis it runs anyway - and from 0.005 rad (about 0.3 deg) reads a
copy of the image rotated straight around its centre, at the same size. The angle comes back as the
page's `skew` (degrees counter-clockwise). Only that in-memory copy is rotated; the page image in the PDF
never is (invariant 2). No gate is needed: below 0.3 deg nothing changes, and the benchmark shows no
category other than `skewed` moving.

**Placement** (`graft.ts`): Tesseract builds its text-only layer against the straightened copy, so the
whole layer is turned back by `skew` around its centre, composed into the transform that already handles
the crop box and `/Rotate`. Word sizes, baselines, spacing and line order still come from Tesseract's own
renderer, unchanged.

**Results** keep `skew` per page, so a resumed job places layers the same way (`PIPELINE_VERSION` 2). The
summary and the "try a few pages" results show which pages were tilted and by how much.

Rejected:

- **A separate Leptonica WebAssembly build** to find the angle. Leptonica is already inside
  tesseract.js-core and Tesseract's estimate is exact to 0.05 deg (above). A second build would add an
  Emscripten toolchain and copy every 300 dpi page (~34 MB of RGBA) into another, never-shrinking heap.
- **Drawing each word ourselves** at the tilted angle with a standard PDF font. Standard fonts are
  WinAnsi-only (no CJK, Arabic, Devanagari, or even Polish "ł"), sizes from bounding boxes misplace
  baselines, and it would throw away Tesseract's line structure and the shared glyph-less font (ADR 12).

## Results

Benchmark, macOS, pinned Chromium, character error rate (full set: all 383 pages; quick set: the first
4 pages of each category, as gated on every pull request):

| Category              | Full, before | Full, after               | Quick, before | Quick, after |
| --------------------- | ------------ | ------------------------- | ------------- | ------------ |
| `skewed` (OCR)        | 17.21%       | 2.32%                     | 19.77%        | 2.17%        |
| `skewed` (copy-paste) | 17.21%       | 2.31%                     | 19.76%        | 2.16%        |
| All pages (OCR)       | 4.43%        | 2.96%                     | 3.98%         | 2.62%        |
| Every other category  | -            | identical to two decimals | -             | identical    |

The native Tesseract CLI, which does not deskew, scores 13.99% on `skewed` (BENCHMARK.md).

Placement: words on pages tilted +3 and -2 deg land within 3 pt of where they were drawn, at the tilt
angle (`e2e/ocr.spec.ts`). Without turning the layer back they are 15.7 pt off.

Steeper tilts ([ADR 16](0016-steep-tilt.md), 2026-11-30): pages Tesseract reads as empty because it
missed the tilt are measured from their pixels and read again. QA pages tilted -15 to +15 deg, which
came back empty from about 5 deg up, all read in full, with the layer at the tilt angle. The benchmark
is unchanged (quick set: every category identical to two decimals; no benchmark page reads as empty,
so none takes the new path).

Speed, back-to-back runs with the order alternated: straight pages are unchanged (all straight categories
together within 2.5%, inside run-to-run noise; the line finding done to measure the tilt is reused).
Tilted pages take about a third longer (`skewed`: 59 -> 44 pages per minute) for the second layout pass
on the straightened copy.

## Consequences

- The straightened copy is rotated around the image centre without growing, so its corners are cut
  off. On a tilted scan those corners are scanner background outside the turned paper, so no text is
  lost in practice; text pressed right into a page corner could be.
- Tesseract measures the tilt only up to about 4 deg reliably: its layout analysis finds it from text
  edges aligned down the page and searches only about 4 deg either side of vertical. Beyond that a page
  often reads as completely empty, deskew on or off (in outside testing, -5 and +8 deg pages did).
  Such pages are now measured from their pixels and read again straightened
  ([ADR 16](0016-steep-tilt.md)).
- `ocrmypdf --redo-ocr` refuses `--deskew`, because its deskew rewrites the page image. ClearScan deskews
  in the equivalent mode without touching the page.
