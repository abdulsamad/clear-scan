# 2. Use tessdata_fast English, pinned by commit and hash

Date: 2026-11-27 - Status: accepted

## Context

On 60 pages of real low-resolution (144 ppi JPEG) scans, the larger `tessdata_best` integer model
(Tesseract.js's default) read the letter `O` as `0` inside identifiers far more often (0 of 18
well-formed registration numbers vs 16 for `tessdata_fast`). `tessdata_fast` matched `ocrmypdf` on the same
pages, within noise, on every pattern check.

## Decision

Ship `tessdata_fast` models, downloaded at build time from commit
`87416418657359cb625c412a48b6e1d6d41c29bd` of tesseract-ocr/tessdata_fast and verified against SHA-256
hashes in `packages/core/src/langs/manifest.json`. The English model is byte-identical to the one
Homebrew's Tesseract ships.

## Consequences

Builds are reproducible and a tampered or truncated model fails the build. Revisit when the benchmark
(M2) can compare models across a larger, public corpus.

## Measured again on the benchmark (2026-12-31): still tessdata_fast

The floating-point `tessdata_best` models (commit `62367fe704461011109aafb29855b0ebb74b6f3d`), read by the
app's own pipeline, core build and settings on the benchmark's pages; only the model differed. Character
error rates; seconds are per page with one worker on a 2-core arm64 server:

| Category                     | Pages | Fast   | Best   | Pages better / worse / same | Seconds, fast / best |
| ---------------------------- | ----- | ------ | ------ | --------------------------- | -------------------- |
| `urdu`                       | 12    | 21.90% | 20.95% | 10 / 1 / 1                  | 2.9 / 3.5            |
| `typescripts`                | 21    | 7.95%  | 7.91%  | 6 / 13 / 2                  | 4.4 / 9.4            |
| `letters`                    | 9     | 6.52%  | 6.84%  | 3 / 4 / 2                   | 4.2 / 6.6            |
| `register`                   | 12    | 3.59%  | 3.17%  | 9 / 3 / 0                   | 8.3 / 18.1           |
| `arabic`, quick set          | 4     | 2.91%  | 2.81%  | 2 / 2 / 0                   | 3.7 / 6.4            |
| `chinese`, quick set         | 4     | 4.56%  | 4.47%  | 3 / 1 / 0                   | 10.2 / 12.9          |
| `historical-1827`, quick set | 4     | 0.39%  | 0.39%  | 2 / 1 / 1                   | 2.4 / 4.3            |
| `scan-200`, quick set        | 4     | 0.08%  | 0.05%  | 3 / 1 / 0                   | 4.6 / 9.6            |

- Best takes 1.2-2.3 times as long and is 6-16 times the download (gzipped: English 2.0 to 12.8 MB, Urdu
  1.0 to 7.4, Arabic 0.7 to 11.4, Simplified Chinese 1.7 to 12.0). It took up to about 75 MB more memory.
- The letter `O` in identifiers is still read worse: of the 75 registration numbers in `register`, fast
  read 19 fully right, best none.
- Urdu gains letters, not words: 63% of words are wrong with either model.
- The best Arabic and Chinese files carry Tesseract settings of their own. The table is with our fast files'
  settings; untouched, they read 2.81% and 4.41%.
- Four pages a category can't settle small differences, the Urdu, Arabic and Chinese pages are synthetic,
  and no phone was tested.

So there is no best model for some languages and no "more accurate, slower" switch. To repeat it, see
`tools/spikes/README.md` (`best-models`).
