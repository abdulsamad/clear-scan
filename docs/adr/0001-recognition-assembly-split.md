# 1. Split recognition from assembly; no engine interface yet

Date: 2026-11-27 - Status: accepted

## Context

The first version grafted each page's new text layer into the output PDF as soon as that page was
recognised. That tied OCR to PDF editing and made resume, a CLI, or a second OCR engine awkward.

## Decision

`ocrPdf()` runs two phases. **Recognition**: parallel Tesseract workers turn each rendered page into a
plain `PageResult` (text, text-only PDF layer, confidence). **Assembly**: strip the old invisible text,
overlay each layer, save. Rendering takes an injected canvas factory, so `packages/core` never touches
`document` and can run outside the browser later.

Tesseract-specific code lives in one module (`engine/tesseract.ts`) but there is **no `OcrEngine`
interface yet**: an interface with a single implementation adds indirection without proving the
abstraction. It will be extracted when the second engine is added.

## Consequences

Page results can be stored and resumed. Assembly runs after recognition rather than overlapping it,
adding roughly 10 ms per page.
