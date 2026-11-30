# 19. Objects defined twice: pdf-lib uses the copy the xref points at

Date: 2026-11-30 - Status: accepted

## Context

Every job opens the file twice: pdf.js renders and recognises the pages, pdf-lib strips the old text and
grafts the new layer, matched by page index. That only works if both libraries read the same objects.

They read objects differently. pdf.js, like every viewer, looks an object up through the cross-reference
chain: the section `startxref` points at, then its `/XRefStm`, then `/Prev`, the first entry for a number
winning. pdf-lib 1.17.1 reads the file front to back, ignores the xref, and keeps the last copy of any object
number it meets twice. For an ordinary incremental update both rules give the newest revision. But a file
can carry a copy the xref does not point at (a stray or out-of-order definition, an object appended after
the last revision). A QA file whose `/Pages` object appears a second time with the kids reversed made
pdf.js read pages Alpha, Bravo, Charlie and pdf-lib Charlie, Bravo, Alpha: the output had page 1's image
with page 3's text, page 3 the reverse, and the pages in reverse order, with no error.

## Decision

`loadEditable` (`packages/core/src/xref.ts`) replaces `PDFDocument.load`. It runs pdf-lib's own parser
(a subclass that records every object number assigned more than once), and only if there is such a
duplicate it reads the xref chain the way pdf.js does and swaps in, for each duplicated object, the copy
the xref points at: a top-level object at its offset, or a member of an object stream. Offsets count from
`%PDF-`, as in pdf.js. Files without duplicates are loaded exactly as before.

When pdf.js would not keep using the xref, nothing is swapped. pdf.js 6.5 rebuilds the xref by scanning
the file, keeping the last definition (pdf-lib's rule already), in exactly these cases: no xref section
can be read; reading the trailer's `/Root` or the catalog's `/Pages` fails; or a bad entry (one that does
not lead to its own `num gen obj` header, or has another generation) turns up on the way to the first
page (`checkFirstPage`) or the last page (`checkLastPage`, which on any other failure walks the whole page
tree). `loadEditable` replays those lookups through the xref, with the same page-tree walk and `/Count`
skipping, to decide. A bad entry anywhere else only fails the object that uses it and pdf.js keeps the
xref, so the other duplicates are still swapped. A duplicated object whose own entry is free, missing, bad
or unreadable keeps pdf-lib's copy. Any unexpected error in this step keeps pdf-lib's own result.

pdf-lib is not patched. The parser classes it exports are subclassed or called (`PDFParser`,
`PDFObjectParser`, `PDFXRefStreamParser`, `decodePDFRawStream`), and the `PDFDocument` constructor that
`load` itself calls is called directly (it is private only in the type declarations).

## Consequences

- The text layer lands on the page pdf.js recognised, and the output's page order matches the input as
  viewers show it. Legitimate incremental updates (table or xref-stream chains, hybrid files) still
  resolve to the newest revision.
- Cost only on files with duplicates: one pass over the xref chain and the lookups pdf.js makes to open the
  file (trailer, catalog, the walks to the first and last page).
- Not replayed: for a linearized file pdf.js reads the first page directly (the walk is its fallback) and
  takes the page count from `/N`. A linearized file that also has duplicates and a bad entry on its
  page-tree path could be decided differently; none has been seen.
- Depends on pdf-lib internals that are stable at the pinned 1.17.1 (the parser's `context`, the private
  constructor). Upgrading pdf-lib must re-run `packages/core/test/xref.test.ts`, which checks the page order
  against pdf.js itself.
- Not covered: an object the newest xref marks free but pdf-lib still holds (pdf.js reads null), and a
  trailer dictionary that differs from the one at `startxref` (pdf-lib keeps the last one in the file).
  Neither has been seen in the QA set. Page lists that disagree for other reasons (page-tree damage) are a
  separate problem.
