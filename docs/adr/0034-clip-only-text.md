# 34. Clip-only text (render mode 7) goes where its clip changes nothing

Date: 2026-12-01 - Status: accepted

## Context

Render mode 7 shows text that is never painted: its glyphs only add to the clipping path, at the
text object's ET. Some OCR layers use it instead of mode 3. It stayed in the output, searchable next
to the new layer, because removing it can change the clip, and ADR 15 keeps text objects in clipping
modes for that reason.

## Decision

In `stripInvisibleText` (`packages/core/src/strip/tokenizer.ts`), mode-7 text is removed like mode-3
text when nothing is painted through the clip it sets: from the text object's ET to the Q that
undoes it (or the end of the stream), there is no fill, stroke, shading, inline image, XObject draw or
text that paints. The text object then no longer counts as clipping, so it is dropped once nothing else
is left in it. The clip of a form ends with the form, and assembly wraps a read page's content in
q/Q, so the end of a stream bounds it too. The check is linear in the stream's length.

Text in modes 4 to 6 (painted and clipping) is visible and is kept. So is mode-7 text in a Type 3
font: pdf.js paints Type 3 glyphs in every mode but 3, so such text counts as painted, and clips, as
in mode 4. A font counts as Type 3 unless the resources show it is of another type: text in a font the
stream shows without selecting it (inherited by a form) or that the resources don't list stays.

## Consequences

- Mode-7 OCR layers, which paint nothing after them, are removed. Mode-7 text used as a real clip (text
  filled with an image or a pattern through it) stays, with its effect.
- Tests: `packages/core/test/strip-clip.test.ts`.
