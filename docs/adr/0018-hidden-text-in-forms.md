# 18. Hidden text in forms: any depth, and the render mode a form inherits

Date: 2026-11-30 - Status: accepted

## Context

Stripping the old OCR layer cleaned the Form XObjects a page lists, but not forms drawn by those forms,
and it read every form as if it started in render mode 0. A form starts with the graphics state of the
place that draws it, so in `3 Tr /Fm0 Do` the text Fm0 shows without a `Tr` of its own is invisible. Both
kinds of old hidden text survived, searchable and copyable, next to the new layer (QA files
`c01-nested-form-garbage` and `c02-form-inherits-mode3`).

## Decision

- Forms are cleaned at any depth, copy-on-write like the forms a page draws directly (ADR 17). A form
  whose own text changes, or that draws a form that changes, gets a cleaned copy with its own /Resources
  and /XObject dictionaries pointing at the nested copies. Copies are allocated before they are filled
  in, so forms that draw each other (a cycle) point at each other's copies. Originals are never changed:
  a page kept as is still draws them. The walks are iterative and remember what they entered, so cycles
  and very deep nesting cannot hang or overflow the stack. A form whose stream cannot be decoded is left
  as it is (`decodeStream` returns `null`, as ADR 15 defines it).
- Text a form shows in the render mode it inherits is stripped only when **every** use of the form that
  we can find draws it in mode 3, because one cleaned copy serves every OCR'd page. This is worked out by
  `prepareForms`, an explicit assembly step that runs once before any page is changed (`graftLayer` gives
  pages their own resource dictionaries, which would hide how the document shares them):
  - Only forms the OCR'd pages' content actually draws (following `Do`, through nested forms, not every
    entry a resource dictionary lists) are tested for depending on the inherited mode (stripped once
    from each starting state; the results are reused for cleaning and dropped once a form is cleaned).
  - If one does, the pages the output shows (the list the caller passes, kept pages too) and their
    annotation appearances are walked through nested forms, tracking `Tr`, `q` and `Q` (`BT`/`ET` do not
    reset the mode), but only where their resources can lead to such a form.
  - A reference to such a form anywhere reachable from the catalog that the walk does not account for
    (a pattern, a soft mask, a name nothing draws) counts as drawn visibly.
- Fail closed: if a stream cannot be read for sure, the document holds a page (`/Type /Page`) the caller
  did not list, or more than `DRAW_WALK_LIMIT` (200,000) draws are followed in all (finding the forms the
  OCR'd pages draw and walking their uses share one budget), no inherited-mode text is stripped;
  everything else is cleaned as usual. Without `prepareForms`, `cleanPage` strips no inherited-mode text.
- `prepareForms` is async, yields to the browser about every 15 ms, and takes the job's abort signal: a
  cancel rejects it with an AbortError at its next step.

## Consequences

- Old hidden text inside nested forms, or hidden by an inherited render mode, no longer reaches search
  and copy-paste in the cases above, and pages kept as is are untouched.
- A form drawn invisibly in one place and visibly in another keeps its inherited-mode text everywhere.
  Removing it from the invisible uses only would need one copy per starting state (the memo key in
  `formKey` is where that state would go).
- The walk sees uses only on the pages it is given. A page the page tree hides from pdf-lib but pdf.js
  shows must be in that list; an untyped page dictionary outside it is not detected.
- Not seen by the walk either: a resource dictionary shared between a page and a pattern, Type 3 glyph
  or soft mask that draws the same form visibly. Such a form would be stripped as if only the page used
  it.
