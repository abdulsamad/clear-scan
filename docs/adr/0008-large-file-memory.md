# 8. Memory on very large PDFs - GO, with a Safari risk

Date: 2026-11-27 - Status: accepted - Spike: `tools/spikes/memory.spike.ts`

## Measured

Load with pdf-lib and pdf.js (as the pipeline does), graft a realistic text layer onto every page,
save. Peak resident memory of the whole browser (all processes, including its idle baseline):

| Engine   | 116 MB, 1,244 pages | 385 MB, 792 pages |
| -------- | ------------------- | ----------------- |
| Chromium | 1.05 GB             | 1.64 GB           |
| Firefox  | 1.76 GB             | 2.03 GB           |
| WebKit   | 1.96 GB             | 3.34 GB           |

All completed without crashing in 11-28 s. A full run adds the OCR workers (roughly 100-200 MB each).

## Decision

Keep the current whole-document approach for this phase. WebKit (Safari) uses noticeably more memory;
at 300 MB+ inputs on 8 GB machines it is the most likely to run out. Planned mitigation for a later
phase: write the output as an incremental update (append new content streams and an updated xref to
the original bytes) instead of re-serialising the whole document with pdf-lib.

## Update (2026-11-28): WebKit kept every page image during recognition, fixed

The spike above measured loading and assembly. Recognition itself also grew in WebKit, by about
25-45 MB per OCR'd page that was never given back during the run, so large jobs could run Safari
out of memory. Measured with one 96-page scanned job in Linux WebKit
(`mcr.microsoft.com/playwright:v1.65.1-noble`, 2 CPUs, 7 GB), peak resident memory:

| Workers | Code   | Whole container        | Page process | Network process (Blobs) | Time  |
| ------- | ------ | ---------------------- | ------------ | ----------------------- | ----- |
| 1       | before | 6.4 GB                 | 3.9 GB       | 2.4 GB                  | 351 s |
| 1       | after  | 2.6 GB                 | 1.5 GB       | 0.2 GB                  | 87 s  |
| 3       | before | 7.2 GB, crash at p. 92 | 4.6 GB       | 2.4 GB                  | -     |
| 3       | after  | 3.3 GB                 | 2.2 GB       | 0.3 GB                  | 79 s  |

Memory now stays flat through the run. Chromium was flat before and after (1.7 GB container peak).
Output text is identical in every run, and the accuracy benchmark is unchanged. The resume test
runs 96 pages in WebKit again: 3.7 min, 4.3 GB peak in that container (it had been cut to 32).

Two causes, both only visible in WebKit:

- pdf.js turns page images into ImageBitmaps in its worker (via OffscreenCanvas) and transfers
  them. WebKit kept those bitmaps (about 15 MB per scanned page) alive, even after the document was
  destroyed, and more so with several pages in flight. In WebKit the pipeline now opens documents
  with `isOffscreenCanvasSupported: false`, so images arrive as plain pixel data; rendering there is
  also faster. Only in WebKit: the same option turns off pdf.js's native JPEG decoding (used in
  Firefox) and its shrinking of images too big for a canvas, which pdf.js would then draw blank. So
  a WebKit document with an image over 4096x4096 pixels first checks that a canvas that size works
  in this browser (not on iOS), and keeps bitmaps when it does not (`allowImageBitmaps` in
  `render.ts`). Other browsers keep pdf.js's defaults, as does the bench (Chromium), so reference
  renders still match.
- `unlessAborted` raced every wait against one shared promise that never settles. Each race left a
  reaction on that promise holding its result, so every page's rendered image (a 25 MB Blob, held by
  the network process) stayed reachable until the job ended. It now uses `raceAbort`, whose listener
  goes away when the wait settles.

Not the cause: the PPM Blob handed to Tesseract. Passing or transferring an ArrayBuffer instead
changed nothing once the leaks were fixed, so the Blob stayed (until the update below). Memory measured after a job on Linux
can also stay high without being reachable: glibc's adaptive mmap threshold leaves freed page-sized
buffers in heap arenas (`MALLOC_MMAP_THRESHOLD_=131072` returns them). That is allocator behaviour,
not something the app holds.

## Update (2026-11-30): page images go to Tesseract as bytes, not a Blob

Pages from about A1 up (A1, A0, posters) failed in WebKit with "File could not be read! Code=0". Such
a page is rendered at the 50-megapixel cap, a ~150 MB PPM. Tesseract.js reads a Blob back with
`FileReader` on the main thread before posting the bytes to its worker, and WebKit's network process
gives up on a Blob that size ("Too much data buffered while waiting for the previous multipart part
to be handled"). A2 (~105 MB) still worked. Chromium and Firefox read any size.

`renderPage` now returns the PPM as an `ArrayBuffer`, which Tesseract.js wraps without copying and
posts (copies) to its worker, as it did with the bytes it read from the Blob. Tesseract gets the same
bytes, so recognition is unchanged: output text is identical before and after for the control files
in WebKit and Chromium. Memory: one copy fewer per page in flight (no Blob plus a read-back copy), but
the copy now sits in the page's own heap instead of WebKit's network process.
Measured in macOS WebKit with the 600-page QA file, alternating builds: peak resident memory 3.45 and
3.21 GB before, 3.24 and 3.22 GB after, all 600 pages in 130-148 s, so no change in peak or growth.

Rejected: a grayscale (1 byte per pixel) image would also fit, but changes what Tesseract binarises,
so recognition would have to be proven identical; a lower pixel cap costs accuracy on large pages.
