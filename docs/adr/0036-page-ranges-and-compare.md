# 36. Pages to try are typed as ranges, and the result is compared side by side

Date: 2026-12-02 - Status: accepted (replaces ADR 14's thumbnail strip, five-page cap and per-page
text list)

## Context

ADR 14's review card drew a thumbnail for every page and let the visitor tick up to five to try. On a
file with hundreds or thousands of pages that is a long strip to scroll and many pages to draw just to
find the few worth trying, and the cap of five got in the way of someone who wanted to check a whole
chapter or two separate sections. The result of a try was a list of each page's image beside the plain
text read from it, which says what was read but not whether the searchable PDF selects and copies it
where the words are.

## Decision

**Pages to try are typed, as in a browser's print dialog** (`apps/web/src/sample.ts`): page numbers
and ranges separated by commas, such as `3-5, 71-75`. `71-` runs to the last page and `-5` from the
first; a range written backwards, an en or em dash and stray commas are taken too. The box is filled in
with ADR 14's default pages (second, middle, second-to-last), written as ranges. There is **no limit**
on how many pages a try has: the hint under the box gives the count and a rough time (about 5 seconds
per page per worker, from the README's measured speed), the status shows the time left once three
pages are read, as a conversion does, and a try can be cancelled. Text that can't be read gets a plain
message ("This file has 100 pages. Type numbers from 1 to 100.") that turns into an error only once the visitor leaves the field
(`:user-invalid`).

**No page is drawn until a try has finished.** The card has no thumbnails; opening a preview still
parses the file twice (page count, the editable copy to cut pages from), but draws nothing.

**The result opens in a large dialog, one page at a time, as scanned beside searchable.** The left side
is the original page; the right side is the same page of the sample's searchable PDF, opened with pdf.js
(`openResult` on the preview, `packages/core/src/preview.ts`) and drawn with pdf.js's own `TextLayer` on
top: transparent text over each word, which the visitor can select, copy and find with the browser's
find, as in a PDF reader built on pdf.js. "Show text" makes those words visible where they sit, with the
scan faded behind them. (Since ADR 42 the original has its own text layer too.) Previous and Next (and
the arrow keys) move between the tried pages; only the pair on screen is drawn. The dialog opens on its
own when a try finishes, unless the tab is hidden or another dialog is open; "Compare pages" opens it
again. The per-page text list is gone: the page itself shows the text. (The sample PDF was offered for
the visitor's own reader until ADR 72.)

- The result's pdf.js copy uses the original's pdf-lib copy to decide on ImageBitmaps (ADR 8): the
  sample holds a subset of the file's images, so that choice is never less safe. Original and result
  pages share one drawing turn on the main thread. The result closes when the next try has one
  (ADR 72), or with a settings change or the preview.
- The text layer's CSS is a short excerpt of pdf.js's `web/pdf_viewer.css` in `components.css`
  (credited there). Importing the whole file would add 5,000 lines of viewer styles and make the web
  app depend on pdfjs-dist directly.
- The dialog reuses the language picker's `.sheet` styles and its exit transition, now in `dialog.ts`.

**The card asks a question and shows how to answer it** (`askForPages`, added 2026-12-31). The field is always filled
in, so an example in its placeholder was never seen, and "11-13" didn't fit a short file. The heading, which labels the
field, now asks which pages to try first or next, says when one or none is left, and the line under it names the pages
tried and gives an example that fits the file.

## Consequences

- A file of any length opens at once with nothing drawn, and any set of pages can be tried in one go.
- A large try is in effect a conversion of those pages that is never saved for resume (ADR 14) and
  never counted (it sends no usage event; since 2026-12-24 the conversion's says only that a try came
  first, ADR 13), and while it runs the preview's two copies of the file sit beside it. The estimate
  makes that a visible choice, and Cancel stops it.
- What the right side shows is what pdf.js makes of the output. It is the same layer Firefox's viewer
  and other pdf.js readers use; other readers (PDFium, Preview) may join words into lines differently.
- On pdf.js upgrades, compare the copied text-layer CSS with the new `pdf_viewer.css`.
