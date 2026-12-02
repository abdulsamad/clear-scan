# 26. Form fields are not read

Date: 2026-12-01 - Status: accepted

## Context

Pages were drawn for OCR with pdf.js's print defaults, which draw every printable annotation, form
fields included. A filled-in field's current value was therefore recognised and put in the new text
layer. The field itself stays in the output, still fillable, so:

- its value appeared twice in search and copy-paste (in viewers that search fields), and
- once someone edited the field, the layer still held the old value, invisible and searchable.

The classifier read the page the same way, so a field's value also counted as the page's own text.

## Decision

Pages are read with pdf.js's `AnnotationMode.ENABLE_FORMS` (`READ_ANNOTATIONS` in
`packages/core/src/render.ts`): pdf.js then leaves form-field widgets off the canvas, as its viewer does
when it draws them as HTML on top. Everything else is still read: the page content and the other
annotations (stamps, free text, ink). `renderPage` and `analysePage` both use it, so what the page is
classified by is what OCR would read. Thumbnails and sample previews still use the default and show
the fields as they look.

pdf.js still draws signature fields in this mode, and fields it can't show as HTML (`noHTML`,
`hasOwnCanvas`).

`PIPELINE_VERSION` is 4: saved results from before may contain field values.

## Consequences

- A field's value is no longer in the text layer or the `.txt` output. Fields stay searchable only
  where a viewer searches form fields itself.
- A form that was flattened (its values drawn into the page content) is read as before: there are no
  fields left to skip.
- A page that reached 50 visible glyphs only through its field values used to be kept as is. It now
  has too little text of its own and is read by OCR, without the fields.
- Tests: `packages/core/test/classify.test.ts` (a filled field is not counted), `render.test.ts` (the
  mode is passed to pdf.js).
