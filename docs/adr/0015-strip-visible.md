# 15. Stripping old text never changes what the page looks like

Date: 2026-11-30 - Status: accepted

## Context

Assembly removes the old invisible OCR text (render mode 3) before adding the new layer (ADR 12). A QA
pass found several ways that removal changed the rendered page, breaking invariant 2 ("visible page
content is never modified"):

- When a stream had no visible text left, whole `BT ... ET` objects were dropped, including the state set
  inside them. But only the text matrix belongs to a text object: colours (`rg`, `k`, `cs`/`sc`...),
  `gs`, line width, dash and the text state (`Tc Tw Tz TL Tf Tr Ts`) are part of the graphics state and
  still hold after `ET`. A red box drawn after the text turned black, an opacity set by `gs` was lost,
  and a form drawn after the text, whose text inherited `3 Tr`, became visible.
- `"` (`aw ac string "`) was replaced by `T*`, losing the word and character spacing it sets, so later
  visible text was respaced. More generally, removing a string moves the pen back: visible text on the
  same line that starts where the invisible string ended shifts left.
- pdf-lib decodes `FlateDecode` but ignores `/DecodeParms /Predictor`. A content stream compressed with a
  PNG predictor was read with its row filter bytes still in it; the rewrite corrupted operators and
  numbers, or (PNG "Up" rows) nothing was recognised and the old text stayed.
- Inline image data ended at the first `EI` between whitespace. Binary data containing those bytes was
  cut short, and the tokenizer then "removed text" inside the image bytes.

## Decision

In `packages/core/src/strip/`:

- **A dropped text object keeps its state.** Only `BT`, `ET`, text positioning (`Td Tm T*`) and the
  invisible strings go. Everything else stays where it was. Text state settings stay only while
  something later can still see them: a kept text-showing operator, `T*`, or a `Do` that may draw a form
  (forms inherit the text state; names known to be images do not count), until the same setting is made
  again or a `Q` undoes it. `TD` keeps its leading (`-ty TL`); a dropped `"` keeps `aw Tw ac Tc`. So the
  common case (`BT /F0 9 Tf 3 Tr ... ET` with nothing after it but images) still leaves no text, and the
  old fonts can still be dropped.
- **An invisible string that visible text continues from is kept.** Removing it without moving the pen by
  the same amount would shift the visible text, and that amount needs the font's glyph widths, which the
  tokenizer does not have. In a text object that keeps visible text, `'` becomes `T*` and `"` becomes
  `aw Tw ac Tc T*`. Text objects whose render mode clips (4-7) keep their `BT`/`ET`.
- **Predictors are undone** before reading: PNG (all five row filters) and TIFF predictor 2 at 8 bits.
  Anything else (a predictor on an earlier filter of a chain, TIFF at other depths) makes `decodeStream`
  return `null`, and that page or form is left as it is.
- **Inline images end where their data ends**: at `/L` when given, at the computed size for unfiltered
  data, after `>` or `~>` for ASCII filters, and otherwise at the first `EI` that is followed by ordinary
  content-stream syntax. When that cannot be established, the stream is left as it is.
- **Fail-safe.** After rewriting, every non-text operator with its operands, and every inline image byte
  for byte, is compared with the original. Any difference keeps the original stream.

When in doubt the stream is left alone (and its fonts kept): old invisible text staying in the file is a
far smaller harm than a changed page.

## Consequences

The QA files that changed the page (colour, opacity, inherited render mode, `"` spacing, predictors,
`EI` inside image data) now render pixel for pixel as their input. Some old invisible text stays where it
used to be removed: strings that visible text on the same line continues from, text in streams with an
unsupported predictor or an inline image whose end is uncertain. A text state setting that a later form
or visible text uses now stays outside the text object (for example `/F0 12 Tf 3 Tr /Fm0 Do`), which also
keeps that page's old font resources. Removing such strings exactly would need glyph widths from the
page's fonts (simple, CID and Type 3), a possible later improvement.
