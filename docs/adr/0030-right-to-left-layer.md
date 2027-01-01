# 30. Right-to-left words are written in visual order, as other PDFs write them

Date: 2026-12-01 - Status: accepted

## Context

Copy-paste from Hebrew and Arabic pages came out backwards. Tesseract's own text (the `.txt`) is right;
its PDF layer writes each right-to-left word with a mirrored text matrix (`-1 0 0 1 x y Tm`, the x axis
pointing left) and the word's characters in reading order from its right end. Measured on Hebrew and
Arabic pages: pdf.js copied every word spelled from its end, and PDFKit (Preview) reversed the letters,
the words and the order of the lines.

PDFs made by other tools write right-to-left text differently. Chromium's PDF printer, for example,
draws each line from left to right with an unmirrored matrix, the glyphs of each word in visual order,
and marks such words `/ReversedChars` (the PDF standard's marked-content tag for it). PDFKit reads that
perfectly. pdf.js spells each word right and lists the words of a line from left to right, as it does
for every right-to-left PDF.

## Decision

`readableRightToLeft` (`packages/core/src/engine/layer.ts`) rewrites a recognised page's layer into
that form, when Tesseract's text has right-to-left letters and the layer has a mirrored word:

- Each word's box is worked out from Tesseract's placement (`Tm`, `Td`, the font size, `Tz`, and
  GlyphLessFont's glyph width, /DW 500). A mirrored word is placed again at its left end with the
  matrix unmirrored, over the same baseline, length and stretch.
- Its glyphs are put in visual order: right-to-left runs reversed, runs of digits or Latin letters
  (numbers inside Hebrew, Arabic-Indic digits included) kept in their order, and the runs reversed. A
  word that is exactly reversed is marked `/ReversedChars`; one with a number in it is not, since
  reversing it whole would reverse the number.
- A sign that goes with a number (%, $, the shekel sign, the degree sign: the Unicode bidi algorithm's
  European terminators) stays on the number's side, as rule W5 says: "10%" on a Hebrew line is drawn
  "10%". After an Arabic letter on the same line, a European number is an Arabic number (rule W2) and
  the sign stands apart on its left, as Arabic text shows it. The words of a line are taken in
  Tesseract's reading order for that.
- The words of each line that holds a mirrored word are drawn from left to right, each moved forward by
  `Td` from the one before. PDFKit takes a pen that moves back for the start of a new line. A line is
  the words with the same direction whose baselines are within half a font size: Tesseract's per-word
  baselines drift along a sloping line.
- Anything else Tesseract doesn't write (other text operators, kerning in `TJ`, a font with /W) leaves
  the layer as it is. A layer without mirrored words stays byte for byte as Tesseract wrote it,
  unless its punctuation is corrected (ADR 81).

`PIPELINE_VERSION` is 7.

## Consequences

- Hebrew pages copy line for line in reading order in PDFKit; Arabic too, but for fragments Tesseract
  itself put on a baseline of their own. In pdf.js every word is spelled right; the words of a line come
  from left to right, as from any right-to-left PDF.
- Search highlights cover the same boxes as before. Left-to-right pages and their layers are unchanged.
- Tests: `packages/core/test/layer.test.ts` (visual order, signs with numbers, boxes, a tilted stretched word, layers left as
  they are), `e2e/ocr.spec.ts` (Hebrew and Arabic pages: every copied word as Tesseract read it).
