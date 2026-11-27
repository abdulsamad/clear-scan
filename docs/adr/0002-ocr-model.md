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
