# 17. Clean shared objects copy-on-write; kept pages draw the originals

Date: 2026-11-30 - Status: accepted

## Context

A PDF can mix born-digital pages, which are kept as is (ADR 12), with scanned pages that get a new text
layer. Such pages often share objects: a template footer drawn as one Form XObject on every page, one
`/Resources` or `/XObject` dictionary, sometimes one `/Contents` array. Assembly used to clean a form in
place (`doc.context.assign` over the original), so cleaning a scanned page removed the hidden text from
the same form on every page that drew it. A QA file showed it: page 1 (kept) and page 2 (scanned) draw one
footer with hidden keywords; the result card said page 1 was "kept as is", but its keywords were gone
from the output PDF (they were still in the `.txt`). That breaks invariant 7: pages that already have
real text are left untouched.

pdf-lib also edits shared objects on its own: `drawPage` wraps the page's `/Contents` array in `q`/`Q`
and appends the layer's drawing to it in place, and adds the layer to whatever `/XObject` dictionary the
page uses (the reason for the per-page copies added with ADR 6).

## Decision

Assembly changes only the page being OCR'd, never an object another page might use.

- **Forms are cleaned copy-on-write** (`strip/page.ts`, `cleanForm`). The cleaned form is a new object;
  only the OCR'd page's own `/XObject` entry is pointed at it. The original stays as it was for kept pages,
  annotations or anything else that draws it.
- **One cleaned copy per form** (`FormMemo`): every OCR'd page that draws the same form reuses the copy
  made for the first, so a footer shared by 500 scanned pages adds one object, not 500. The memo is keyed
  by the original form (`formKey`); if a form ever has to be cleaned differently depending on how it is
  drawn (the graphics state at its `Do`), that state goes into the key.
- **The page owns what it changes, first** (`graft.ts`, `graftLayer`): before cleaning, the page gets its
  own `/Resources` and `/XObject` dictionaries and its own `/Contents` array (shallow copies; entries still
  point at the same images, fonts, forms and streams). Only then are entries repointed or appended to.
- **Originals nothing draws any more are dropped** before saving by `removeUnreachableObjects` (ADR 12), so
  a file whose pages are all OCR'd carries only the cleaned copies, as before.

## Consequences

- Kept pages, and every object they draw through, stay exactly as they were
  (`packages/core/test/graft.test.ts` compares a kept page's whole object graph before and after).
- When kept and OCR'd pages share a form that holds old hidden text, the output carries both the original
  and one cleaned copy. That is the price of leaving the kept page untouched, and it is one form, not one
  per page.
- Content streams were already replaced, never edited in place; cleaning keeps doing that. Any new step in
  assembly that edits an object must either create it or first give the page its own copy.
