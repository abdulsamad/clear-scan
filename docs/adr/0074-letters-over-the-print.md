# 74. Hidden text is laid over the print it stands for

Date: 2026-12-31 - Status: accepted

## Context

A word found in the comparison (ADR 49) was marked beside its print: "him" in "him," ended inside its m, on the
searchable side as well as the original's. With "Show text" on it looked right, as the mark is always on the hidden
text; it was that text which was not over the print. Three things in the files cause it:

- An OCR's font has no shapes and one width for every letter. pdf.js lays it out in a monospaced font, so a narrow
  letter takes as much of its word as a wide one.
- Tesseract stretches each word over its box together with the space after it, so a word of three letters covers
  three quarters of its print.
- Older layers can be set as tall as the space between lines, which pdf.js then joins into runs of a whole line: marks
  reached into the line above, and words within a line drifted.

## Decision

`fitLetters` (`apps/web/src/letters.ts`) lays the monospaced runs of a finished text layer out anew, once the page's
image is there too:

- **The page's ink says where the words are.** For each run it looks at a band of the image along the baseline, and
  ends a word at its last ink. A run of several words is split at the gaps in the ink that leave every word nearest to
  the width its letters have. Where nothing comes close (a picture, text that isn't what is printed), words keep the
  places the file gives them.
- **The font is the one whose letters fit those widths best:** serif, sans-serif, or monospaced for typewritten text.
  The size follows from it where the text is set too tall.
- Text at an angle, or on a page with /Rotate, is looked at in a copy of the image turned level with it.
- Only monospaced runs are touched, and the text stays the same, so counts and `readText` still agree. Lines of
  several right-to-left words are not split.

It is only for show: the exported PDF is as Tesseract writes it, and other viewers mark words as they did.

## Consequences

- Marks, selections and "Show text" fit the print on both sides. About 10 ms a page in Chromium, Firefox and WebKit.
- A side's text can be found and selected once its image is drawn, not before.
- Correcting the layer in the exported file as well would help in other viewers. It changes every saved page
  (`PIPELINE_VERSION`) and needs the full benchmark, so it is a decision of its own.
- Tests: `apps/web/test/letters.test.ts`.
