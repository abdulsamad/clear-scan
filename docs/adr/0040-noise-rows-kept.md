# 40. Rows of small specks are kept, not dropped as noise

Date: 2026-12-03 - Status: accepted

## Context

After ADR 38, the end-to-end test that reads three lines of Arabic failed in CI: the copied text had no
third line, the one with the invoice number. It passed on macOS. Looking closer:

- In a Linux container on arm64, the same test lost the first line instead, and it lost a line both at
  the scan's own 200 dpi and enlarged to 300 dpi as before ADR 38. On macOS it read all three.
- Read directly with tesseract.js on the page as Linux draws it, Tesseract returned two of the three
  lines in every layout mode tried (PSM 3, 4, 6 and 11), with deskew on or off, with either core build.
  Which line went missing changed with the resolution and the mode.
- The page is clean, large, black-on-white text. Turning off one setting,
  `textord_noise_rejrows` (Tesseract's "reject noise-like rows"), brought every line back at both
  resolutions. Turning off its word-level counterpart, `textord_noise_rejwords`, did not.

That check drops a whole row of the page when most of its pieces are small specks. Arabic letters carry
dots above and below the line, and joined letters make few large pieces, so a line of Arabic can look
like a row of specks. Whether it crosses the threshold depends on slight differences in the pixels, which
is why each platform lost a different line and why ADR 38's change of resolution moved the failure. It
was a fault before ADR 38 too, and it drops real text silently, with nothing to show it was there.

## Decision

`startWorkers` (`packages/core/src/engine/tesseract.ts`) sets `textord_noise_rejrows` to 0 for every
worker, next to PSM 3, so no row is dropped for looking like noise. It applies to every language: the
check exists for specks on noisy scans, and on the benchmark it never changed a result (below), so a
per-script exception would add a rule with nothing to show for it.

## Consequences

- The Arabic test reads all three lines in CI's Linux, in a Linux container on arm64, and on macOS.
- The full benchmark (383 pages, Latin scripts) is unchanged in every category: character, word and
  copy-paste error rates all equal to the run without this change, including the `noisy` category's 40
  pages of salt-and-pepper noise and blur.
- Specks that really are noise can now reach the recogniser as a row. On the benchmark that produced no
  extra text; Tesseract's word-level noise check (`textord_noise_rejwords`) and the recogniser's own
  confidence still apply.
- Not measured: Arabic, Persian or Urdu accuracy over many pages. The corpus has no right-to-left
  category; a dropped line in such a category would be the first sign of a regression.
- Saved page results can differ, so it shares `PIPELINE_VERSION` 9 with ADR 38 (neither has been
  released yet).
