# 37. Text layers are drawn with exact quarter turns

Date: 2026-12-03 - Status: accepted

## Context

On pages with `/Rotate` 90, 180 or 270, copying text in Firefox (and in the review's compare dialog,
ADR 36) put almost every word on a line of its own: the benchmark's `rotated` file gave 553 line breaks
for 647 words. Upright pages copied one line per line.

Tesseract shows each word with its own horizontal stretch (`Tz`), so the word fills its box on the scan.
pdf.js decides where a line ends by comparing each word's position with the one before. When the text's
matrix is exactly upright or an exact quarter turn it compares positions directly. Otherwise it takes
the text as tilted and first turns positions back, dividing both coordinates by the word's horizontal
scale, which includes `Tz`. The distance across the line is then scaled differently for each word, and a
change of stretch reads as a jump to another line. Readers that do not use pdf.js (Preview, through
PDFKit) are not affected.

pdf-lib's `drawPage` writes a quarter turn with `Math.cos` and `Math.sin`: a cosine of 6e-17 for 90
degrees, not 0. That was enough to send every turned page down pdf.js's tilted path.

## Decision

`graftLayer` (`packages/core/src/graft.ts`) draws the layer with one matrix of its own instead of
`drawPage`, with the cosine and sine of a quarter turn written as exactly 0, 1 or -1 (`cosSin`). The
drawing is otherwise what `drawPage` wrote: `q`, the matrix, the layer's `Do`, `Q`. The same exact values
are used where the placement turns points (`turn`), so a quarter turn with a deskew adds no stray terms.
A test grafts words with different stretches onto pages at each `/Rotate` and checks pdf.js reads two
lines.

## Consequences

- Turned pages copy and search in pdf.js readers as upright pages do: 40 or so line breaks per page of
  the `rotated` benchmark file, one per line. Nothing changes for other readers, nor where the words are.
- Stored page results are unchanged (the layer is placed when the file is put together), so no
  `PIPELINE_VERSION` bump.
- **Still open: tilted pages.** A layer turned back by a deskew (ADR 6, from about 0.3 degrees) is
  really tilted, so pdf.js still splits its lines word by word: 539 line breaks for 646 words on the
  `skewed` file's first page (2.8 degrees). Preview copies the same files cleanly. The fault is in
  pdf.js's `applyInverseRotation` (pdfjs-dist 6.5.438, the latest release), which divides the distance
  across the line by the stretch along it; dividing it by the matrix's own vertical scale would fix it.
  A workaround in the layer would cost every reader something: character spacing (`Tc`) in place of
  `Tz` makes pdf.js put spaces inside stretched words, and stretching words both ways makes their
  selection boxes taller or shorter than the words.
