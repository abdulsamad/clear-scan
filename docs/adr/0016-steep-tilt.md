# 16. Steeply tilted pages: measure the tilt from the pixels when Tesseract reads nothing - GO

Date: 2026-11-30 - Status: accepted - Builds on ADR 6 (deskew)

## Context

Pages tilted by about 5 degrees or more often came back with no text at all ("No text was found on any
page"), with deskew on or off (ADR 6, Consequences).

The cause is in Tesseract's page layout analysis (PSM 3), not in rendering or deskew. Tesseract finds
the page's tilt from text edges that line up down the page (tab stops: left margins, right margins of
justified text). Its search for the next aligned edge only looks about 4 degrees either side of vertical
(`kMaxSkewFactor` = 15 in `alignedblob.cpp`, plus a small alignment tolerance). When no aligned edge is
found it assumes the page is straight, the tilted lines cannot be followed, and the whole page is
discarded: no blocks, no words, `GetGradient` 0, so `rotateAuto` never straightens anything. The
native `tesseract` 5.5 CLI does the same ("Empty page!!").

Measured with tesseract.js and the app's settings (PSM 3, `rotateAuto`), synthetic 300 dpi pages:

| Tilt (degrees)                 | -15 to -10 | -8    | -7    | -6 to -4 | -3 to +7 | +8    | +10 to +15 |
| ------------------------------ | ---------- | ----- | ----- | -------- | -------- | ----- | ---------- |
| 4 lines of text (QA pages)     | empty      | empty | empty | read     | read     | empty | empty      |
| 36 lines of text (a full page) | empty      | read  | empty | empty    | read     | read  | empty      |

It is all or nothing: either Tesseract measures the tilt and reads everything (mean confidence 95), or
it returns no words at all. Which side a page falls on between about 4 and 8 degrees depends on line
spacing, margins and even single pixels: the QA page tilted -5 degrees read from a Ghostscript render but
not from pdf.js's render of the same page, whose pixels differ only in anti-aliasing and one row of
height. That is why it looked like a rendering problem.

## Decision

**Retry only pages that read as next to nothing.** `recognize` (`engine/tesseract.ts`) keeps the
`rotateAuto` pass of ADR 6. If it finds fewer than 3 words, the tilt is measured from the page's
pixels (`skew.ts`) and, when that finds text lines tilted at least 1 degree away from the angle
Tesseract used, the page is read once more from a copy turned straight by the measured angle
(tesseract.js's `rotateRadians`, the same same-size rotation `rotateAuto` uses). The second reading
is kept if it has more words and Tesseract's mean word confidence for it is at least 50 (ADR 7's
threshold); its angle then becomes the page's `skew`, so placement (ADR 6) is unchanged.

**Measuring** follows Leptonica's `pixFindSkew` (what `ocrmypdf --deskew` uses), which looks at the
text lines rather than their edges: reduce the page to 75 dpi, keep the cells darker than an Otsu
threshold, shear them by each candidate angle and score how sharply the ink falls into rows (sum of
squared differences between neighbouring row totals). A sweep from -30 to +30 degrees in half-degree
steps at 37.5 dpi finds the peak, a 0.05-degree search at 75 dpi refines it. Confidence is the peak's
score over the median score of the sweep: 28-68 on text pages (also with 6% salt-and-pepper noise),
1.3-2.6 on blank speckled pages and random blobs, 10 on a photo-like gradient; a retry needs 5. On
blank pages the measurement stops after the reduction (too little ink). It runs on the main thread
and yields every few milliseconds, like rendering.

Accuracy against the angle the page was drawn at: within 0.05 degrees on the QA pages and synthetic
pages from -15 to +15 degrees, within 0.1 at 20 and 25 degrees (`packages/core/test/skew.test.ts`
checks -25 to +15 to 0.1 degrees).

Benchmark (quick set, macOS, pinned Chromium): every category's character error rate is identical
before and after, `skewed` 2.17% and `clean` 0%; no benchmark page reads as empty, so none takes the
new path.

Straight pages and pages Tesseract reads cost nothing: the check is a word count of the first result.
A page that would have come back empty costs the measurement (65-145 ms in Node on a busy M1, in
slices of a few ms) and one more recognition.

Rejected:

- **Always measuring ourselves and passing the angle** instead of `rotateAuto`. It would save the
  second layout pass on tilted pages, but Tesseract's own measurement is exact where it works, the
  benchmark is built around it, and every page would pay for reading its pixels on the main thread.
- **Retrying at a few fixed angles** (e.g. +/-5, +/-10 degrees). Up to several extra recognitions per
  page, also for every blank page, and still only approximately straight.
- **Other page segmentation modes for the retry.** PSM 11 (sparse text) reads some tilted pages
  without straightening, but the +8 degree QA page came back in fragments and out of order. PSM 4
  (one column) finds nothing either.
- **Leptonica's own `pixFindSkew`.** tesseract.js-core does not export it, and the worker cannot be
  changed without patching the dependency further (ADR 11).

## Consequences

- Pages tilted up to 15 degrees either way read like straight ones in testing (all 10 QA sweep pages
  from -6 to +8, two-page -5/+8, -15 to +15, full pages at -12 to +15), with the layer within about
  1 pt of the drawn words, at their angle. Pages at 20 and 25 degrees read too, except words the
  tilt had pushed off the scanned page itself. The straightened copy is the same size as the page
  (ADR 6), so text tilted into its corners can be cut off.
- Saved results change for such pages: `PIPELINE_VERSION` 3.
- Beyond 30 degrees a page is closer to sideways; that is ADR 7's case.
- Pages without text that have line-like structure are read twice. Measured with real OCR on 47
  pages without text or with 1-2 words (photos full-page and inset, inset photos tilted -7/4/12,
  gradient, noise, textures, ruled and graph paper and form boxes straight and tilted 6/-9, hatching,
  a logo with and without a word, 1-2 words straight and at 8 degrees): the second reading ran on 15
  (tilted photo insets, textures, hatching, tilted ruled pages, the tilted logo) and found no words on
  any of them, so nothing was added; pages with 1-2 real words kept them. The confidence floor of 50
  is a guard for the cases this set did not cover: junk read from pictures scores far lower (a photo
  Tesseract read 20 junk "words" from on its first pass scored 25), straightened text 90-95.
- A page still next to empty after this is read once more for faint ink, turned by the same angle, if
  it has marks the size of writing ([ADR 57](0057-faint-ink-short-turns.md), 2026-12-24).
