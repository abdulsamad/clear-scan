# 31. Japanese and Traditional Chinese load their vertical models too

Date: 2026-12-01 - Status: accepted

## Context

Books and documents in Japanese and Chinese are often set in vertical columns. Tesseract reads those
only with a separate vertical model (`jpn_vert`, `chi_tra_vert`, ...). ClearScan offered them as
languages of their own ("Japanese (vertical)", downloaded on first use), so someone who picked
"Japanese" for a vertical book got garbage, with nothing to tell them why.

Measured end to end, one synthetic page each (character error rate of Tesseract's text):

| Language            | Horizontal, alone | Horizontal, + vertical | Vertical, alone | Vertical, + vertical |
| ------------------- | ----------------- | ---------------------- | --------------- | -------------------- |
| Japanese            | 8.3%              | 8.3%                   | unreadable      | 16.5%                |
| Traditional Chinese | 17.7%             | 17.7%                  | 91.7%           | 24.0%                |
| Simplified Chinese  | 17.7%             | 42.7%                  | 95.8%           | 85.4%                |
| Korean              | 1.4%              | 1.4%                   | 100%            | 73.2%                |

## Decision

Japanese and Traditional Chinese always load their vertical model with them (`VERTICAL_MODELS` and
`modelsFor` in `packages/core/src/langs/catalog.ts`; `prepareEngine` loads `modelsFor(languages)`, so a
job and the idle preload load the same models, and the job key hashes the models loaded). Both vertical
models are hosted on the site, so choosing a hosted language still fetches nothing from the CDN.

Not paired: Simplified Chinese (its vertical model made horizontal text much worse) and Korean (still
poor on vertical text, which is rare). Their vertical models stay choosable on their own.

`PIPELINE_VERSION` is 8.

## Consequences

- Vertical Japanese and Traditional Chinese read with the language people pick. Each costs one more
  model per worker (3.0 MB and 1.8 MB), loaded once and cached.
- The site hosts 27 models (25 languages plus the two vertical models).
- One page per case is little evidence; a benchmark category for vertical text (which needs a CJK font
  and public-domain text) would be the way to revisit this.
- Tests: `packages/core/test/languages.test.ts` (`modelsFor`, both hosted), `e2e/ocr.spec.ts` (a vertical
  Japanese page read with Japanese chosen).
