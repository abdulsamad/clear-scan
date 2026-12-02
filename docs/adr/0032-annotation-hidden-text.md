# 32. Old hidden text is removed from annotation appearances too

Date: 2026-12-01 - Status: accepted

## Context

Old invisible OCR text was removed from a read page's content and from the forms it draws (ADRs 15,
17, 18), but not from its annotations. An annotation's appearance stream (a stamp, a free-text note, a
checkbox state) is a form too, and old invisible text in one survived next to the new layer: still
searchable in viewers that search annotations.

## Decision

`cleanPage` (`packages/core/src/strip/page.ts`) also cleans the appearances of the page's annotations
(`cleanAnnotations`): each appearance stream under /AP (normal, rollover and down, and each state of an
appearance with states) goes through the same copy-on-write form cleaning and memo as the forms a page
draws. The annotation's /AP is replaced by a copy that points at the cleaned streams; the original
streams are never edited, so anything else that uses them still draws them.

An annotation that a page kept as is shows too (an annotation listed by two pages, as broken files
have) is left alone. `prepareForms` records those, from every page the output shows; without
`prepareForms` no annotation is cleaned. An appearance stream without `/Subtype /Form` is left as it is,
as such streams are in a page's resources. A page whose /Annots is not an array has no annotations, as
pdf.js reads it: one broken page doesn't stop the file.

## Consequences

- Old hidden text in annotation appearances no longer outlives the new layer; how annotations look does
  not change (the same fail-safe as for any form, ADR 15).
- Annotation dictionaries of read pages are edited in place (their /AP only), so links to them (from
  form fields, popups or the structure tree) keep working.
- Tests: `packages/core/test/strip-annotations.test.ts`.
