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
