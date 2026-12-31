# 11. Language models: 25 hosted, the rest from a pinned CDN folder, all hash-checked

Date: 2026-11-27 - Status: accepted - Builds on ADR 5 (CSP spike) - Since ADR 76 the CSP also allows Cloudflare's page
view script, so a visit makes a third-party request unless Global Privacy Control is on

## Context

Supporting more than English means shipping Tesseract models (0.4-12 MB each, 123 usable languages,
355 MB in total) without weakening the privacy guarantee or bloating every deploy.

## Decision

- **25 widely used languages are hosted on the site** (`BUNDLED_LANGUAGES` in
  `packages/core/src/langs/catalog.ts`; 28 MB gzipped). The other 98 are downloaded on first use from
  `cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@<commit>/`, the only outside origin the CSP allows.
- **Every model is checked against a committed SHA-256** (`packages/core/src/langs/manifest.json`,
  produced once by `tools/langs/hash-models.ts`), after un-gzipping, whether it came from the site, the
  CDN or the browser cache. A tampered or truncated file is rejected.
- **The app owns fetching and caching** (Cache API, bucket named after the model commit) and hands the
  verified bytes to Tesseract.js as `{ code, data }`; Tesseract.js's own downloader and IndexedDB cache
  are disabled (`cacheMethod: 'none'`).
- The picker explains any CDN download (name, size, host, fingerprint check) before it happens, and
  allows up to 4 languages per document.
- `frk` is excluded: in the tessdata_fast repository it is a symbolic link to `deu_latf`, which jsDelivr
  serves as 20 bytes of path text.

## Tesseract.js bug, patched

Tesseract.js 7.0.0's `initialize` builds the language string from `l.data` (the model bytes) instead of
`l.code` when given `{ code, data }` objects, so initialisation never completes. We apply a one-line fix
with `pnpm patch` (`patches/tesseract.js@7.0.0.patch`). Because the shipped worker differs from upstream,
its `/lib/` folder name carries a content hash so a one-year cache can never serve the unpatched file, and
the file starts with a "Modified" notice (Apache-2.0 section 4b). Drop the patch once upstream fixes it.

## Consequences

The default experience (English) makes no third-party request. Picking a non-hosted language makes one
download per language per browser. Benchmark results for French, German, Spanish and Portuguese match
the native Tesseract CLI within 0.1 points (BENCHMARK.md).
