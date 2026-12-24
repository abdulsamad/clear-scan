# 44. Compare pages after a full conversion

Date: 2026-12-06 - Status: accepted

## Context

The side-by-side comparison (ADR 36, 42, 43: the page as scanned beside the searchable result, with
selectable text on both sides) existed only for pages that were tried before converting. After a full
conversion, the card said "worth checking: pages 4, 17 (low confidence)" as plain text. The only way to
look at those pages was to download the PDF and open it in another reader, which is where the visitor
is least able to compare it with the scan.

## Decision

- **One comparison dialog, two uses.** The dialog moved out of `review.ts` into `compare.ts` (markup in
  its own `<template id="compare-tpl">`). It works on core's `PageViews`, which the preview and a result
  both implement, and takes the steps to go through: a page of the original paired with a page of the
  result, and how that page read. A try pairs its k-th page with the sample's k-th page; a whole file
  pairs a page with the same page of the result (a conversion keeps every page in place). Behaviour
  inside the dialog is unchanged for tries.
- **A finished card gets a button beside its downloads**, unless every page kept its real text (then
  there is nothing new to look at):
  - With pages worth checking (below 60% confidence, or not readable, each once, in page order) it
    reads "Check 3 pages" and steps through only those, opening at the first ("1 of 3"). Those are the
    pages the visitor was told to look at; stepping past the other hundreds would bury them.
  - With none, it reads "Compare pages" and steps through the whole file from page 1.
  - Each page number in "worth checking: pages 4, 17" is a button that opens the same dialog at that
    page (`pageListParts` in `format.ts` keeps the list's shortening: "and 4 more" stays text).
- **It reuses the preview's code path.** Opening the original is `openPreview` on `job.file`; opening
  the output is `openResult` on the "Searchable PDF" Blob. Pages are drawn exactly as in a try,
  including WebKit's ImageBitmap rule (which needs the pdf-lib copy that `openPreview` makes).
- **Opened on demand, released on close.** Nothing is opened until the button is clicked (the card
  says "Opening pages" and keeps focus meanwhile); the file and the Blob are read then, and let go of
  when the dialog closes (Close, Esc): the preview and result are closed and the image URLs revoked.
  The next click opens again. Opening can fail (offline after load, a file moved on disk): the card
  says "Couldn't open the pages to compare. The files are still ready to download." and the downloads
  are untouched.
- **One file's pages at a time** (ADR 14, 8). Opening a check first closes an open review preview. Its
  release joins the same `released` promise as a preview's, so a conversion that starts meanwhile
  waits for it. The other way round, a waiting file's preview does not open by itself while a check is
  open, and opening a preview closes a check still opening.
- **A conversion may start while the dialog is open.** The visitor chose to look (as in ADR 14: a
  preview opened by hand during a conversion is allowed). The dialog is modal, so the page behind it
  can't be used until it closes anyway.

## Consequences

- The first click on a finished file costs a parse of both PDFs (a few seconds for large files), as
  opening a preview does. The comparison is not kept between clicks: that is memory (two copies of
  the file plus the result) a visitor who looked once should not keep paying for.
- Pages are drawn on the main thread one at a time, as in a try, so a 1,000-page file opens at once;
  only the page on screen is drawn.
- `compare.ts` is loaded with the review and summary code (preloaded with the engine), so the page's
  first load grew only by the button and its handlers.
- A check's result is the file exactly as downloaded: what the visitor sees is what they get.
- Pages worth checking exclude blank pages and pages kept as they were: nothing was read on them.
  They include pages that couldn't be read, so a file whose OCR failed on every page still gets the
  button, to see what came out. Since [ADR 57](0057-faint-ink-short-turns.md) (2026-12-24)
  they also include pages no text was found on though they aren't blank.
