# 20. One page list: pdf.js's pages, matched to pdf-lib's copy by object

Date: 2026-11-30 - Status: accepted

## Context

pdf.js draws and reads every page; pdf-lib adds the text layers. Both walk the file's page tree, and
they used to be matched by page number. On a sound file that is the same thing. On a damaged tree it
is not, because the two walk it differently:

- A page without `/Type /Page`: pdf.js takes any node without `/Kids` for a page, pdf-lib skips it. The
  review card offered to convert 2 pages, 3 were read, and the job then failed with a raw range error.
- A page object listed twice in `/Kids`: both show it twice; pdf-lib returned the same page for both
  numbers, and grafting a second layer onto it failed inside pdf-lib.
- A loop in `/Kids`: pdf.js detects it, pdf-lib's recursive walk overflowed the stack ("Maximum call
  stack size exceeded", "too much recursion").

In every case the failure came after every page had been read. Had the counts matched but the order
differed, text would have landed on the wrong page without any error.

## Decision

`pageList` (`packages/core/src/pages.ts`) builds the one list of pages that the preview, recognition and
assembly use: pdf.js's pages, in pdf.js's order (what viewers and the preview show), each paired with the
very object pdf.js read, looked up by reference in pdf-lib's copy. pdf-lib's own page-tree walk is not
used by the pipeline or the preview (`getPage`, `getPageCount`, and `save`'s `addDefaultPage`, which
counts pages; `saveCompact` turns that off). The form analysis of ADR 18 (`prepareForms`) is given this
list too, de-duplicated, as the same leaf objects the layers are then grafted onto: its view of which
pages draw a form must be pdf.js's, or a form drawn visibly on a page pdf-lib's walk misses could be
stripped.

- A page object listed twice is one page: it is read for each place it appears (so the `.txt` and page
  count follow the viewer), but gets one text layer.
- pdf-lib only treats a dictionary as a page or a page-tree node when it has the matching `/Type`. Such
  nodes are given their type in memory only; nothing saved changes.
- pdf-lib reads inherited attributes (size, rotation, resources) by climbing `/Parent` links
  recursively. A `/Parent` pointing at nothing (a missing object, or null on a page) ends the chain, as
  in pdf.js. A loop there, or a `/Parent` that is something other than a dictionary, is refused with a
  plain message rather than repaired. (Loops are read since ADR 27.)
- A file without pages gets "This PDF has no pages." from the pipeline too (it used to save it with a
  blank page added), and a page pdf.js counts but can't find gets the damaged-page-list message. Both
  happen before anything is read.

The page tree itself is never repaired or rewritten: the output's tree is the input's, damage included,
so other viewers show the same pages as before, now with text. (Except a `/Parent` loop, since ADR 27.)

## Consequences

Opening a file asks pdf.js for every page's reference up front (0.1 to 0.3 s per 1,000 pages, measured
in Node). The review card's count is always the number of pages converted. A file whose `/Parent` links
loop was refused although pdf.js could draw it; ADR 27 now reads it.
