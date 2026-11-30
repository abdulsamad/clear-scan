# 12. Output quality: smaller files, digital pages kept, confidence surfaced

Date: 2026-11-28 - Status: accepted

## Context

Output files were about 24% larger than their input. Measuring a 10-page sample object by object showed
why: stripping the old invisible text left the original content streams in the file unreferenced (pdf-lib
saves every object it holds), the cleaned pages still carried the old OCR's text objects and fonts, and
every page's text layer embedded its own copy of the same glyph-less font. Separately, pages that already
had real text (born-digital pages) were OCR'd anyway, putting their text in the file twice.

## Decision

**Smaller output** (`packages/core/src/compact.ts`, `strip/`):

- When stripping leaves no text-showing operator in a stream, the now-empty text objects are removed too
  (only then: text state set in one text object carries over to later ones). Refined by ADR 15: a
  dropped text object now keeps the effect of the state set inside it.
- Font resources nothing uses any more are dropped - from a copy of the resource dictionary, never a
  shared one, and never when a form without its own resources might borrow the page's fonts.
- All text layers share one copy of the (byte-identical) glyph-less font, matched by a structural
  fingerprint of the font and its streams.
- Before saving, every object unreachable from the document trailer is deleted.

**Pages that already have real text are kept exactly as they are** (`classify.ts`): from pdf.js's
operator list, a page with at least 50 visible glyphs and less than 50% of its area covered by images is
not OCR'd; its existing text goes into the `.txt`. Scans with a small visible stamp or page number are still
OCR'd. A "Re-read pages that already have real text" option forces OCR.

**Confidence is surfaced**: each result card shows the average OCR confidence and lists up to five pages
under 60%, as pages worth checking by hand.

## Results

| File                           | Input    | Before          | After          |
| ------------------------------ | -------- | --------------- | -------------- |
| 10-page scanned journal sample | 0.98 MB  | 1.18 MB (+19%)  | 0.88 MB (-11%) |
| 1,244-page scanned journal     | 116.1 MB | 142.4 MB (+23%) | 107.5 MB (-7%) |

The full journal's clean-up takes about 50 ms; peak memory is unchanged. For comparison, `ocrmypdf`
produced 105.2 MB for the same journal. Benchmark scores are identical to the baseline in every category,
for both the OCR text and the copy-paste text.

## Consequences

Output is now usually smaller than the input. Classification adds one pass over each page's operator list,
which pdf.js caches and reuses for rendering. Pages with real text are never stripped or re-layered unless
forced.
