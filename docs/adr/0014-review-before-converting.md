# 14. Review before converting: try a few pages first, and a summary after

Date: 2026-11-29 - Status: accepted

## Context

Dropping a file started the full conversion at once. A visitor who only wanted to know whether ClearScan
reads their kind of scan well had to wait for the whole file - 15-40 minutes per 1,000 pages - before
seeing any result. When a file finished, its card showed one line of text, although the pipeline already
returns per-page confidence, the output size and what happened to each page.

## Decision

**Files wait on a review card.** A dropped file no longer starts on its own. Its card shows the page
count and a strip of page thumbnails, with three pages ticked (the second, the middle and the
second-to-last; all pages of a short file). The visitor can tick up to five, try them, and then convert the
whole file - or convert straight away. Several dropped files share a "Convert all files" button. (Since
ADR 36 the pages are typed as ranges, with no limit and no thumbnails. Since ADR 41 the button sits just
above the first waiting file.)

**Trying pages runs the unchanged pipeline on a small PDF.** `openPreview` (`packages/core/src/preview.ts`)
opens the file the same way `ocrPdf` does (`open.ts`: pdf-lib for the editable copy and clear errors,
pdf.js with the same WebKit image setting) and copies the picked pages into a new PDF (`sample.ts`).
A sample page looks exactly like the original. Only what it can't show is left out, because many files
give every page one shared resource dictionary listing every image, and a link in a table of contents
copies the page it points to - either would make a three-page sample as big as the whole file:

- images and forms the page's content doesn't draw with `Do` (PDF whitespace, NUL included);
- link and popup annotations, and annotations' references back to pages;
- never anything when it can't be told for certain: a content scan that doesn't add up, a stream that
  can't be decoded, or anything else that may draw with the page's resources (a form or soft-mask group
  without resources of its own, a Type 3 font without them, any pattern). The page is then copied whole.

The document's layer settings (optional content) are copied too, so content hidden in the original stays
hidden. `ocrPdf` runs on that PDF with `resume: false`. The result is shown per page
(image, text read, confidence) and offered as a download, so the visitor can try search and copy-paste
in their own PDF reader. (Since ADR 36 each page is shown as scanned beside the searchable result, with
its text selectable in place.) Nothing in the pipeline changed, so `PIPELINE_VERSION` and the benchmark are
unaffected.

- A sample is never saved for resume and sends no usage event: the event (ADR 13) still means one
  finished, failed or cancelled conversion. (Since 2026-12-24 that conversion's event says, as a yes
  or no, whether a try finished on its card first - and nothing else about the try: not its pages, how
  many, or how they read.)
- A sample does not queue behind a running conversion. Beside one it uses a single worker, so the
  conversion slows only slightly. (Starting a conversion closes the open preview, which stops a sample
  started before it.)
- Encrypted or unreadable files, and files without pages, are reported when the card opens, before
  anyone waits. Any other reason the pages can't be shown (offline, a site update since the page
  loaded) leaves the file ready to convert. The review and summary code is preloaded with the engine.
- Changing the languages or the "re-read pages" option clears a try's results: they no longer say how
  the file would read.

**One preview at a time.** An open preview holds a pdf-lib and a pdf.js copy of its file.

- The first file of a drop opens automatically, but only when no other preview is open and nothing is
  converting. Other files open on "Preview pages", which closes the previous preview.
- Starting a conversion closes the open preview, and the conversion waits until a preview that was
  still opening has let go of its copies. Opening can be cancelled; pdf-lib's parse can't be
  interrupted, but a cancelled open never makes pdf.js's copy.
- So a conversion's peak memory (ADR 8) only grows if the visitor opens a preview by hand while it runs.
- Thumbnails are small JPEGs drawn on the main thread, one at a time, as they scroll into view, so a
  1,000-page file opens at once. One that scrolls away before its turn is dropped from the queue, so
  the pages in view never wait behind ones flicked past. (Gone since ADR 36: nothing is drawn before a
  try.)

**A summary when a file is done** (`apps/web/src/summary.ts`): size before and after, pages read, kept
and blank, time per page, average confidence, words and characters, and a confidence chart with one bar
per page (neighbouring pages grouped beyond 120 bars, a group drawn as low if any page in it is). All of
it is computed from the `OcrResult` in the page; none of it is sent anywhere.

## Consequences

- Converting takes one more click than before. That is the point: nothing long-running starts until the
  visitor chooses it.
- Pages that were tried are OCR'd again in the full conversion (a few seconds). Reusing them would tie the
  sample to the resume store's job key; not worth it.
- A previewed file is parsed twice, once for the preview and once for the conversion (a few seconds for
  100+ MB files), but never held twice at the same time.
- Opening another file's preview during a conversion is allowed and adds that file's memory; the
  visitor chose it, and the sample then uses one worker.
- The review and summary code load with the pipeline, after a file arrives. The page's first load grew
  by about 3 KB compressed (the card flow and its styles), to about 25 KB.
