# 28. A page that fails is kept as it was; the rest of the file is delivered

Date: 2026-12-01 - Status: accepted

## Context

Any error while reading one page (pdf.js failing on that page, Tesseract running out of memory or
aborting in its WebAssembly, an image it refuses) failed the whole job. A 400-page file with one bad
page gave nothing, after every other page had been read. Pages read before the failure were saved for
resume, but the same file then failed at the same page.

## Decision

In `ocrPdf` (`packages/core/src/pipeline.ts`), each page is read in its own `try`. When one fails:

- The page is kept exactly as it was: no new layer, its old text untouched, as a page with real text
  is. Its entry in `pages` has `failed: true` and empty text (also in the `.txt`).
- The error goes into `OcrResult.failures` (page index and error). The web app logs each to the
  console with its page number (`logPageFailures`, `apps/web/src/errors.ts`), as ADR 25 does for jobs.
- It is not saved for resume, so running the same job again (before the file is downloaded) tries
  only the failed pages again.
- Its Tesseract worker is stopped and a new one started before the next page: after a failure inside
  Tesseract a worker can fail every page it gets. If the new worker can't start, the job fails.
- Cancelling is unchanged: an abort is never counted as a page failure.
- If every page fails, nothing is delivered: the job fails with the first page's error, as before.

The card says which pages couldn't be read ("Couldn't read pages 3 and 7, so they're kept as they
were"), and the summary counts them in the Pages tile ("not read"), draws them in the chart as a dashed
outline in the warning colour (above low pages when bars are grouped), and lists them in the details.
"Try a few pages" labels such a page "Couldn't be read".

## Consequences

- A file with a few bad pages converts. Those pages are not searchable, unless they already had text.
- `OcrResult.pages[].failed` and `OcrResult.failures` are new; `keptPages` excludes failed pages.
- A failure that hits every page (a broken engine) still costs one worker start per page before the job
  fails.
- Tests: `packages/core/test/pipeline.test.ts` (ocrPdf with a failing page, and with every page
  failing), `apps/web/test/summary.test.ts`.
