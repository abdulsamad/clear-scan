# 4. Store page results in IndexedDB for resume - GO

Date: 2026-11-27 - Status: accepted - Spike: `tools/spikes/resume.spike.ts`

## Measured

Writing 1,244 page results (40 KB text layer + 3 KB text each), one transaction per page as the
pipeline would, then reading them all back:

| Engine   | Avg write | p95 write | Read all | Storage used | Quota    |
| -------- | --------- | --------- | -------- | ------------ | -------- |
| Chromium | 0.24 ms   | 0.6 ms    | 159 ms   | 56 MB        | ~10.8 GB |
| Firefox  | 1.08 ms   | 1.0 ms    | 151 ms   | 56 MB        | ~10.7 GB |
| WebKit   | 0.25 ms   | 1.0 ms    | 64 ms    | 54 MB        | ~1.0 GB  |

OCR takes roughly 700 ms per page, so saving each result costs under 0.2% of runtime.

## Decision

M5 stores `PageResult`s in IndexedDB (not OPFS) as each page finishes.

## Implemented (M5)

`packages/core/src/store.ts`. Results are saved per page in IndexedDB database `ocr-jobs` under a job key:
SHA-256 of the file, the languages' model hashes, the force-OCR option and `PIPELINE_VERSION`, so a resumed
run only reuses results a fresh run would reproduce byte for byte. Dropping the same file again restores
saved pages and runs only the rest (no OCR engine starts if nothing is left). Results are deleted when the
searchable PDF is downloaded, and jobs untouched for 7 days are purged on the next visit. Storage failures
(private browsing, quota) silently disable resume. An e2e test closes the tab mid-run in Chromium, Firefox
and WebKit and checks the resumed output equals an uninterrupted run.

## Watch out for

- Firefox shows a permission prompt for `navigator.storage.persist()`; the promise may never settle.
  Never await it on the processing path - request it on a user gesture or not at all.
- WebKit's quota is about 1 GB, enough for several large documents; delete results after download.
