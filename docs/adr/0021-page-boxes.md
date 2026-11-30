# 21. Place the text layer over the area pdf.js renders

Date: 2026-11-30 - Status: accepted

## Context

Tesseract reads the image pdf.js renders, so its text layer must cover exactly that area of the page.
Placement used pdf-lib's `getCropBox()`, which takes the page's boxes as written. pdf.js does not: it
renders the CropBox clipped to the MediaBox, with corners put in order, and falls back to defaults for
boxes it cannot use. On files with unusual boxes the two disagreed:

- a CropBox larger than, or offset outside, the MediaBox: the layer was stretched or shifted (up to 1.5x
  wider, words off by 60 to 100 pt);
- an inverted MediaBox (`[612 792 0 0]`): the layer was turned 180 degrees;
- a zero-size MediaBox: all text collapsed into one point;
- no MediaBox at all: pdf-lib threw and the whole job failed during assembly, after every page had been
  read;
- a `/Rotate` that is not a number: the same crash.

## Decision

`displayedPage()` in `packages/core/src/graft.ts` reads the page's area and rotation by pdf.js's rules
(`Page.view`, `mediaBox`, `cropBox`, `rotate` in pdf.js 6.5) from the pdf-lib copy, and `graftLayer`
places the layer on that:

- each entry comes from the page or its nearest ancestor that has it, even when that value is unusable;
- a box is usable when it is four numbers with a positive width and height once its corners are ordered;
- no usable MediaBox: US Letter. No usable CropBox: the MediaBox;
- the view is the CropBox clipped to the MediaBox, or the MediaBox when they do not overlap with a
  positive area;
- a `/Rotate` that is not a number, or not a multiple of 90, counts as 0.

The page's own boxes are left as they are.

We considered carrying the box pdf.js used from rendering to assembly in each `PageResult` instead. That
would follow pdf.js without restating its rules, but it changes what a saved result holds (old saved
results would have to be thrown away), spreads page geometry across recognition and assembly, and kept
pages and resumed jobs would need it too. Restating a dozen lines of rules, checked against pdf.js itself
by `packages/core/test/page-box.test.ts`, keeps assembly self-contained.

## Consequences

- The layer lines up on every box shape pdf.js accepts, and odd or missing boxes no longer fail a job.
- When pdf.js is upgraded, `page-box.test.ts` compares these rules with the new version's `page.view` and
  `page.rotate`; a failure there means the rules changed and `displayedPage()` must follow.
- Do not switch placement back to pdf-lib's `getCropBox()`, `getMediaBox()` or `getRotation()`.
