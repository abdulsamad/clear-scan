# Contributing

Thanks for helping! Bug reports, test PDFs (with nothing confidential in them), fixes and ideas are
all welcome.

## Setup

You need Node 22+ and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm exec playwright install   # browsers for end-to-end tests
pnpm dev                       # http://localhost:5173
```

The first `pnpm dev` or `pnpm build` downloads the English OCR model (about 4 MB) from the pinned
tessdata_fast commit and checks its SHA-256. It's cached in `.cache/` afterwards.

## Checks

```bash
pnpm format:check   # Prettier (pnpm format to fix)
pnpm typecheck
pnpm test           # unit tests (Vitest)
pnpm build
pnpm e2e            # end-to-end tests in Chromium, Firefox and WebKit, against the build
```

CI runs all of these on every pull request, with end-to-end tests in Chromium only; Firefox and WebKit
run when a maintainer starts the CI workflow by hand.

## How the code is organised

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the big picture, invariants and where each kind
of change belongs.

| Path                                    | What it is                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/core`                         | The OCR pipeline. No UI. `ocrPdf()` in `src/pipeline.ts` is the entry point.            |
| `packages/core/src/strip/`              | Removes the old invisible text from PDF content streams.                                |
| `packages/core/src/graft.ts`            | Places the new text layer on each page (handles rotation and crop boxes).               |
| `packages/core/src/classify.ts`         | Decides whether a page needs OCR or already has real text.                              |
| `packages/core/src/compact.ts`          | Output size clean-up: shared fonts, unreachable objects removed.                        |
| `packages/core/src/store.ts`            | Saved page results for resume (IndexedDB); bump `PIPELINE_VERSION` when output changes. |
| `packages/core/src/engine/tesseract.ts` | Everything Tesseract-specific.                                                          |
| `apps/web`                              | The website: `index.html`, `src/main.ts`, styles.                                       |
| `apps/web/vite/libs.ts`                 | Copies workers, WebAssembly and models into versioned `/lib/` folders.                  |
| `apps/web/vite/seo.ts`                  | Generates `sitemap.xml`, `robots.txt` and the page's JSON-LD from `brand.json`.         |
| `e2e/`                                  | Playwright tests. Fixtures are synthetic PDFs built in `e2e/fixtures.ts`.               |
| `brand.json`                            | Product name and links (see `docs/RENAMING.md`).                                        |
| `docs/adr/`                             | Short records of technical decisions.                                                   |

The pipeline runs in two phases: **recognition** (parallel Tesseract workers turn each page into a
plain text-only PDF layer) and **assembly** (strip the old invisible text, overlay the new layers, save).
Page images and visible content are never modified - that guarantee is what the tests protect.

## Languages and models

- Hosted languages are listed in `BUNDLED_LANGUAGES` (`packages/core/src/langs/catalog.ts`); the build
  downloads, verifies and gzips them. Every other language comes from the pinned jsDelivr folder.
- To move to a new tessdata_fast commit, update `commit` in `packages/core/src/langs/manifest.json` and
  run `node tools/langs/hash-models.ts` (downloads every model once and rewrites the hashes).
- Tesseract.js carries a small patch (`patches/`, see `docs/adr/0011`). When upgrading it, check whether the
  upstream fix landed and drop the patch if so.

## Ground rules

- Keep it private: nothing may send a user's file anywhere. The CSP in `apps/web/public/_headers`
  enforces this; don't loosen it without discussion.
- New runtime dependencies need a good reason; open an issue first.
- Keep `pnpm format:check`, `pnpm typecheck` and the tests green.
- Never commit PDFs you don't have the right to publish.
