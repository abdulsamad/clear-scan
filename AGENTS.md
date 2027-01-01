# AGENTS.md

Instructions for AI coding agents working in this repository (humans are welcome too). Read this
first, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design and
[docs/adr/](docs/adr/) for why things are the way they are. If a doc disagrees with the code, the code
wins: fix the doc in the same change.

## What this is

ClearScan makes scanned PDFs searchable entirely in the browser. For each page it renders the image
with pdf.js, re-reads it with Tesseract.js (WebAssembly, parallel Web Workers), strips the old invisible
text layer and overlays a fresh one with pdf-lib. The page images are never touched.

It is a static site on Cloudflare Pages. The only server code is one tiny anonymous usage counter.
**Privacy is the product:** a user's file, its contents and its name never leave the device.

## Ground rules for agents

- Ask before adding, removing or upgrading dependencies, and before committing or pushing.
- Keep changes scoped. No drive-by refactors, renames or reformatting of untouched code.
- Never loosen the CSP, never add a network call that could carry user data, never add third-party
  scripts or analytics. These need a maintainer decision and an ADR.
- Never commit PDFs, scans or OCR output you do not have the right to publish. Test fixtures are
  generated (`e2e/fixtures.ts`, `apps/web/bench/categories.ts`).
- Record a new ADR in `docs/adr/` for any decision someone could reasonably undo by accident (next
  number, `Date: YYYY-MM-DD - Status: ...`, Context / Decision / Consequences). Add it to the index in
  `docs/ARCHITECTURE.md` section 9.

## Commands

Node 22+ (CI uses 24) and pnpm (version pinned by `packageManager` in `package.json`). Run everything
from the repository root.

```bash
pnpm install
pnpm exec playwright install      # once: browsers for e2e and the benchmark
pnpm dev                          # http://localhost:5173
```

Checks, in the order CI runs them:

```bash
pnpm format:check                 # Prettier (pnpm format to fix)
pnpm typecheck                    # every tsconfig in the repo
pnpm test                         # Vitest unit tests
pnpm build                        # apps/web/dist; first run downloads + verifies hosted models into .cache/
node scripts/check-dist.ts        # Cloudflare Pages limits: 20,000 files, 25 MiB per file
pnpm e2e                          # Playwright on the BUILT site: Chromium, Firefox, WebKit
pnpm bench:fetch && pnpm bench    # accuracy benchmark quick set, gated against a baseline
```

Narrower runs:

```bash
pnpm test packages/core/test/tokenizer.test.ts
pnpm e2e --project=chromium e2e/ocr.spec.ts
pnpm bench:report                 # BENCHMARK.md and README's figures from baseline-full-linux.json
pnpm bench:update                 # maintainers: publish the last weekly run's figures; asks, then opens a PR
```

- **E2E tests serve the production build** (`vite preview` on port 4173), so run `pnpm build` after
  changing app or core code or the tests check stale output. Locally, an already-running preview is
  reused.
- E2E runs real OCR jobs. It is slow and capped at 2 workers on purpose (each job uses every core).
  CI runs Chromium on PRs; Firefox and WebKit only when started by hand. Run WebKit yourself for anything touching memory,
  rendering, storage or cancellation - it is the strictest engine.
- The benchmark runs against the dev server (port 5175) in one pinned Chromium.

## Architecture

```
apps/web  -->  packages/core  -->  pdf.js, Tesseract.js, pdf-lib  (npm, exact versions)
    |
    +-- sendBeacon --> functions/api/event.ts  (Cloudflare Pages Function, ADR 13)
```

### Repository map

| Path                                        | Role                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` (`@clearscan/core`)         | The OCR pipeline. No UI. Entry point: `ocrPdf()` in `src/pipeline.ts`.                                                                                              |
| `apps/web`                                  | The website: Vite + plain TypeScript, no framework. `index.html`, `src/main.ts` (review cards, queue, progress, downloads), `src/languages.ts`, `src/styles/`.      |
| `apps/web/src/review.ts`, `summary.ts`      | Pages to try as ranges, compared side by side (`compare.ts`), before and after converting. The summary: figures, chart, chosen page. ADR 14, 36, 44, 59.            |
| `apps/web/src/compare.ts`, `find.ts`        | The comparison dialog and its find box for both sides: matching rules in `find.ts`, other pages read with core's `readText`. ADR 36, 42-44, 49, 66-68, 70-72.       |
| `apps/web/src/letters.ts`                   | Lays hidden OCR text over the print it stands for, so what is found or selected is marked where it is. ADR 74.                                                      |
| `apps/web/src/pull.ts`                      | On a phone the comparison is a sheet: pulled down with a finger, it closes. ADR 72.                                                                                 |
| `apps/web/src/name.ts`                      | A file's name on its card and in the comparison: cut in its middle where there is no room, read in its own script's direction.                                      |
| `apps/web/src/prism.ts`                     | Where the pointer is over the upload panel or a card, for the light on its edge. ADR 39.                                                                            |
| `apps/web/src/headline.ts`                  | The headline's letters go crooked like a bad scan and are put straight: twice, once for people who have converted a file, never after one is added. ADR 77.         |
| `apps/web/src/inputs.ts`                    | What a drop becomes: a card per PDF, and one for its images, sorted by name, made into one PDF by core's `imagesToPdf`. ADR 50.                                     |
| `apps/web/src/unlock.ts`                    | The password field of a card whose PDF needs one; the password stays on the card, in the tab's memory. ADR 53.                                                      |
| `apps/web/src/unprotect.ts`                 | Under a card's buttons: its PDF without that password, or, once converted, its searchable PDF without it. ADR 82.                                                   |
| `apps/web/src/save.ts`                      | Download all as a ZIP (fflate, loaded on click) or save all to a folder: names, limits, streaming. ADR 45.                                                          |
| `apps/web/src/install.ts`                   | Offers the installed app: one line on a finished card on phones and tablets, asked once, and a link in the footer. ADR 75.                                          |
| `apps/web/src/star.ts`, `ask.ts`            | Asks for a star on GitHub: one line on a finished card, once, from the tenth file on. `ask.ts` shows this line and the app's. ADR 78.                               |
| `apps/web/vite/libs.ts`                     | Build plugin: copies runtime files into versioned `/lib/` folders, fetches and verifies hosted models, fills the CDN URL into the CSP.                              |
| `apps/web/sw/`, `apps/web/vite/sw.ts`       | The service worker (`sw.ts`, with its pure routing in `rules.ts`) and the build step that compiles it into `/sw.js` with the precache list. ADR 46.                 |
| `apps/web/vite/seo.ts`, `apps/web/404.html` | Build plugin: `sitemap.xml` (every page), `robots.txt` and the home page's JSON-LD from `brand.json`; the real 404 page. ADR 48.                                    |
| `apps/web/vite/pages.ts`, `partials/`       | The site's pages (the one list for build inputs, sitemap and dist check) and the parts they share: head, social tags, top bar, footer. ADR 54.                      |
| `apps/web/vite/figures.ts`                  | Build plugin: fills `%BENCH_...%` in the pages from the last accepted full benchmark run. ADR 80.                                                                   |
| `apps/web/<guide>/index.html`               | The guides: static, no script but the theme's (`src/guide.ts`) and the page view count, every claim from README, BENCHMARK.md or an ADR. ADR 54.                    |
| `apps/web/src/usage.ts`                     | Sends the one anonymous usage event (skipped under Global Privacy Control).                                                                                         |
| `apps/web/public/outside.js`                | Loads the one outside script, Cloudflare's page view count: pinned by address and hash, skipped under Global Privacy Control, and nothing may depend on it. ADR 76. |
| `functions/api/event.ts`                    | The only server code: validates and stores the usage event in Workers Analytics Engine.                                                                             |
| `e2e/`                                      | Playwright tests on synthetic PDFs built in `e2e/fixtures.ts`.                                                                                                      |
| `tools/bench/`                              | Accuracy benchmark: corpus, runner, scoring, report, per-OS baselines. `changes.ts`, `claims.ts` and `update.ts` publish its figures (ADR 80).                      |
| `tools/spikes/`, `apps/web/spikes/`         | Measurement spikes behind ADRs 4-9. Harness pages are dev-server only.                                                                                              |
| `tools/langs/hash-models.ts`                | Maintainer script: rehashes every language model into the manifest (needs `gh`).                                                                                    |
| `scripts/`                                  | Build checks, `THIRD_PARTY_NOTICES.md` generator, brand assets, README and manifest screenshots, the sample PDF (ADR 63).                                           |
| `test/`                                     | Unit tests for the Pages Function. The web app's own unit tests are in `apps/web/test/` and `apps/web/vite/`.                                                       |
| `patches/`                                  | pnpm patch for tesseract.js (ADR 11).                                                                                                                               |
| `brand.json`, `src/styles/tokens.css`       | Single sources for name/links and for colours, radii, motion (`docs/RENAMING.md`).                                                                                  |
| `wrangler.toml`, `apps/web/public/_headers` | Cloudflare Pages config (output dir, Analytics Engine binding) and security/cache headers (CSP).                                                                    |

### Core modules (`packages/core/src`)

| Module                       | Responsibility                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pipeline.ts`                | `ocrPdf()`: orchestration, progress, cancellation, the `PageResult` contract                                                   |
| `open.ts`                    | Opening a PDF: pdf-lib (editable copy, `OcrError`s) and pdf.js (render copy). Pipeline and preview share it                    |
| `images.ts`                  | `imagesToPdf()`: JPEG, PNG and WebP images as one PDF, their own pixels drawn upright, sized from their dpi (ADR 50)           |
| `xref.ts`                    | `loadEditable()`: pdf-lib load where objects defined twice resolve through the xref, as in pdf.js (ADR 19)                     |
| `encryption.ts`, `crypto.ts` | Protected PDFs: decrypted on opening, with a typed password if needed; encrypted again on saving (ADR 35, 53)                  |
| `unprotect.ts`               | `removePassword()`: the same PDF without the password it was opened with; whether a PDF is signed (ADR 82)                     |
| `pages.ts`                   | The one page list: pdf.js's pages matched to pdf-lib's copy by object, never by number (ADR 20)                                |
| `preview.ts`, `sample.ts`    | `openPreview()`: page count, chosen pages cut into a small PDF to try, both sides' pages and text (ADR 14, 36, 42, 49)         |
| `prepare.ts`, `download.ts`  | Engine scripts and models with byte progress; one shared transfer per URL (preload and job can share)                          |
| `engine/tesseract.ts`        | Everything Tesseract-specific: core build, workers, PSM 3, Sauvola, deskew, faint ink, turned pages (ADR 1, 7, 40, 52, 57, 69) |
| `engine/layer.ts`            | Tesseract's layer with right-to-left words in visual order, as other PDFs write them (ADR 30)                                  |
| `engine/arabic.ts`           | English , ; ? read in Arabic, Persian or Urdu text replaced by the Arabic marks, in every output (ADR 81)                      |
| `skew.ts`                    | A page's tilt measured from its pixels (Leptonica's method), for tilts Tesseract misses (ADR 16)                               |
| `clean.ts`                   | Tesseract's copy cleaned before reading: specks, gaps in 1-bit strokes (ADR 52); counts marks of writing (ADR 57, 65)          |
| `doubtful.ts`                | The words Tesseract trusts too little, placed on the page as shown, for the comparison to mark (ADR 68)                        |
| `render.ts`                  | pdf.js page -> RGB image at the scan's resolution or 300 dpi (ADR 38, form fields left out); turning, halving; yields ~15 ms   |
| `classify.ts`                | Does the page already have real text? (>= 50 visible glyphs, < 50% images; or OCR repeats it, ADR 12, 29)                      |
| `strip/`                     | Content-stream tokenizer that removes old hidden text (mode 3, mode 7, under a full-page image), in forms and annotations too  |
| `graft.ts`                   | Places a text layer on a page: crop boxes, `/Rotate` 0/90/180/270 as exact turns, deskewed layers (ADR 6, 37)                  |
| `compact.ts`                 | One shared glyph-less font for all layers; removes unreachable objects before saving                                           |
| `store.ts`, `resume.ts`      | IndexedDB page results for resume (ADR 4), kept with the file's name; `unfinishedJobs()`; `PIPELINE_VERSION` (ADR 47)          |
| `langs/`                     | `catalog.ts` (`LANGUAGES`, `BUNDLED_LANGUAGES`, `VERTICAL_MODELS`), `manifest.json` (commit + SHA-256s), verified loader       |

### Dependency rules (the main thing to protect)

- `apps/web` depends on `packages/core`. `core` imports nothing else in the repo. `tools/` may import
  both.
- `core` must not touch `document` or `window` at import time. Browser-only APIs (canvas, `caches`,
  `crypto.subtle`, IndexedDB) are used inside functions or injected (`CanvasFactory`).
- PDF and OCR logic stays in `core`; UI stays in `apps/web`.
- `@clearscan/core` has three entry points: `.` (full pipeline and `openPreview`, ~970 KB with pdf.js and
  pdf-lib), `./langs` (catalog only) and `./resume` (list and forget saved jobs, ~3 KB; `store.ts` imports
  only types so it stays light). Code that runs at page load may only use `import type` from
  `.`; the pipeline itself is loaded with a dynamic `import()` (see `apps/web/src/main.ts`). The web
  app's `review.ts`, `compare.ts`, `summary.ts` and `save.ts` are loaded the same way, so keep `main.ts`
  importing only their types. `fflate` is loaded by `save.ts` only when a ZIP is made.
- Package `exports` point at TypeScript source, which only resolves inside this workspace.

### The pipeline

`ocrPdf(bytes, options)` runs two phases, kept apart on purpose (ADR 1):

1. **Prepare:** download engine scripts and models (fetch -> gunzip -> SHA-256 check -> Cache API).
   Open the PDF with pdf-lib (editable copy) and pdf.js (render copy). Load any saved `PageResult`s for
   this job key (file SHA-256 + model hashes + options + `PIPELINE_VERSION`).
2. **Recognition:** N Tesseract workers (`cores - 1`, max 8) pull pending pages. Born-digital pages are
   kept as is; others are rendered at their scan's resolution or 300 dpi (ADR 38) and recognised with
   Tesseract's own text-only PDF renderer (PSM 3, ADR 10). Each result is saved to IndexedDB immediately.
3. **Assembly:** strip old invisible text, graft each new layer, share fonts, drop unreachable objects,
   save, then check cancellation once more.

Recognition produces plain data (`PageResult`); only assembly edits the PDF. Keep it that way: it is
what makes resume, a future CLI and a second engine possible.

Images added together are first made into one PDF (`imagesToPdf`, ADR 50), which is then handled like
any other. Before any of this, a dropped file waits on a review card (ADR 14). Trying a few pages, offered from six pages (ADR 64), runs the same
`ocrPdf` on a small PDF cut from the file, with `resume: false`; it is never saved and sends no usage
event (the conversion's event says only that a try came first, ADR 13). Only one
file's preview is open at a time (each holds two copies of the file); starting a conversion closes it,
and the conversion waits until its copies are released.

### Assets, caching, deploy

- Runtime files are served from `/lib/<package>@<version>/` (patched packages also carry a content
  hash) and Vite output from content-hashed `/assets/`. Both are cached `immutable` for a year, so **a
  changed file must get a new URL** - never overwrite a versioned folder.
- `apps/web/public/lib/` is generated and gitignored. The plugin skips files that already exist, so
  delete that folder to clear stale versions locally.
- The `BUNDLED_LANGUAGES` models are hosted under `/lib/tessdata_fast@<commit>/`; the rest come from
  one pinned jsDelivr folder. All are checked against `packages/core/src/langs/manifest.json` before use.
- A service worker (`/sw.js`, ADR 46) makes the site work offline after a first visit. It stores the page,
  `/assets/` and pdf.js's data at install and the engine scripts when first fetched. It never answers
  language models (core caches those, verified), other origins, `/api/event`, non-GETs or range
  requests; keep it that way (invariants 1 and 3). Its caches are `app-shell-<version>` and
  `app-runtime`; it deletes only those. Adding a file the worker must hold offline means listing it in
  `vite/precache.ts`.
- Deploy is Cloudflare Pages Git integration: every push to `main` runs `pnpm build` and deploys
  `apps/web/dist` plus `functions/`, configured by `wrangler.toml`.

## Invariants (do not break without a new ADR)

1. No code path sends a user's file, its contents, its name, or anything that could identify it off the
   device. All that is sent is the coarse usage event of ADR 13 and the page view
   reports of ADR 76.
2. Visible page content and images are never modified.
3. Every downloaded model is verified against the committed SHA-256 before use.
4. Files under `/lib/` and `/assets/` are immutable at their URL.
5. Benchmark scores are compared only within one pinned browser and Tesseract core build.
6. Storage keys and caches are brand-neutral (`ocr-jobs`, `tessdata_fast-...`), so a rename never
   orphans user data.
7. Pages that already have real text are left untouched unless the user forces OCR.

## Change checklist

| When you change...                                           | Also do                                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Anything that would alter a saved `PageResult`               | Bump `PIPELINE_VERSION` in `packages/core/src/store.ts`, or resumed jobs mix old and new results.                                                            |
| Rendering, engine options, models or classification          | Run `pnpm bench`. If the score change is intended, refresh both per-OS baselines (BENCHMARK.md, "Regression gate").                                          |
| The hosted language set                                      | Edit `BUNDLED_LANGUAGES` and the `bundled` flags in `manifest.json` (a unit test checks they match), run `node scripts/notices.ts`, check the FAQ's numbers. |
| The tessdata_fast commit                                     | Update `commit` in `manifest.json`, run `node tools/langs/hash-models.ts`, re-run the benchmark.                                                             |
| A runtime dependency version                                 | Confirm the `/lib/` URL changes, run `node scripts/notices.ts`. For tesseract.js, check whether the upstream fix landed and the patch can go (ADR 11).       |
| The usage event                                              | Update `parseEvent`, both unit tests, `e2e/usage.spec.ts`, ADR 13 and every privacy note (README, FAQ, guides). Old pages stay accepted; columns append.     |
| The CSP or any network access                                | Needs an ADR. `e2e/languages.spec.ts` asserts other hosts are blocked.                                                                                       |
| The page view script                                         | Read the new file first, then change `outside.js` and `_headers` together and update ADR 76's list of what it sends.                                         |
| UI                                                           | Use tokens from `tokens.css` only; motion follows ADR 39. Check light and dark mode, phone width, keyboard use and `prefers-reduced-motion`.                 |
| Product facts in README (languages, speed, privacy, limits)  | Keep the Questions (FAQ) in `apps/web/index.html` and the guides (ADR 54) in step.                                                                           |
| An accuracy figure, or a sentence that depends on one        | Never type a figure: use `%BENCH_...%` on the pages and `pnpm bench:report` for README and BENCHMARK.md. List the sentence in `tools/bench/claims.ts`.       |
| Product name, tagline or links                               | Edit `brand.json`, then follow `docs/RENAMING.md` (`pnpm brand:assets`, `pnpm readme:screenshots`).                                                          |
| Architecture, a module's responsibility or a measured number | Update `docs/ARCHITECTURE.md` (and this file if the map or rules change).                                                                                    |

## Code conventions

- **TypeScript, strict**, with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and
  `verbatimModuleSyntax` (use `import type` for types). ES2022 target, ES modules everywhere.
- **Prettier:** single quotes, 110-column lines. Run `pnpm format` rather than hand-formatting.
- **Typecheck covers separate tsconfigs:** core `src` and `test`, the web app (with `spikes/`, `bench/`
  and `test/`), the Vite config, the service worker (`apps/web/sw`, WebWorker types), and the root project (`e2e`, `functions`, `scripts`, `test`, `tools`).
- **Scripts run by Node directly** (`node scripts/*.ts`, `node tools/**/*.ts`) use Node's type
  stripping: relative imports need the `.ts` extension, and only erasable syntax is allowed (no
  `enum`, `namespace` or constructor parameter properties).
- **Dependencies:** exact versions (`.npmrc` `save-exact=true`), lockfile committed, Dependabot waits 14
  days before proposing a release. Prefer the platform or an existing dependency over a new one.
- **Comments explain why**, especially for browser quirks and measured trade-offs. Link the ADR.
- **Errors:** user-facing pipeline failures are `OcrError` with a `code` (`encrypted`, `unreadable`,
  `engine`): plain English saying what happened and what to do, with the library's error in `cause`.
  The web app shows only `OcrError` messages; any other error is logged and replaced by a general one
  (`apps/web/src/errors.ts`, ADR 25), so never put a message meant for people in a plain `Error`.
  Best-effort features (resume, preload, usage) fail silently and never break a job.
- **No frameworks in `apps/web`.** DOM work goes through `index.html` templates and small helpers.
- Tests live next to what they protect: `packages/core/test`, `apps/web/test`, `test/`,
  `tools/**/*.test.ts`, `e2e/`. The Node-side build plugins in `apps/web/vite/` keep theirs beside
  them (`seo.test.ts`): the browser tsconfig of `apps/web/test` can't typecheck Node imports.

## Known pitfalls

- **OCR output depends on the browser's image rasteriser** (ADR 3). Never compare benchmark numbers
  across browsers, OSes or Tesseract core builds; baselines are per OS (`baseline-pr-linux.json` gates
  CI, `baseline-pr-darwin.json` gates local macOS runs).
- **Memory, especially WebKit.** A rendered page image is ~25 MB. Do not race waits against one shared
  never-settling promise - use `raceAbort` in `pipeline.ts`, which drops its listener when the wait
  settles. WebKit keeps pdf.js `ImageBitmap`s alive, so `allowImageBitmaps` turns them off there.
- **Cancellation:** terminating a Tesseract worker leaves its job unresolved, so every wait must race
  the abort signal, and cancellation is checked again after saving. Stop workers with `stopWorker` and
  never call one after that (tesseract.js turns the call into an unhandled rejection).
- **Background tabs:** rendering uses `intent: 'print'` and `MessageChannel` yields because
  `requestAnimationFrame` and timers are throttled in hidden tabs. Playwright cannot measure real
  throttling (ADR 9).
- **Storage:** never `await navigator.storage.persist()` (Firefox may never settle it). IndexedDB can
  be missing or full; resume must degrade to off, not fail the job.
- **Build output:** `_headers` must keep the `%MODEL_CDN_URL%` placeholder; the build fails without it.
  `brand.json` placeholders in the HTML pages are `%BRAND_*%`; an unknown one fails the build.

## Before you hand off

- `pnpm format:check && pnpm typecheck && pnpm test` pass.
- For app or core changes: `pnpm build && pnpm e2e` (at least Chromium; WebKit for risky changes).
- For anything that could move OCR output: `pnpm bench` passes or baselines were intentionally updated.
- For a change to how pages are read, also run the full benchmark on the branch before it reaches `main`
  (`gh workflow run full-benchmark.yml --ref <branch>`, about 30 minutes) and put the result in the pull
  request. The quick set reads only 4 pages per category. This matters most for a direct push to `main`:
  CI runs only the quick set there, after the push has deployed, so push the commits to a branch and run
  the full one there first.
- Docs touched by the change (README, ARCHITECTURE, ADRs, this file) are current.
- Fill in `.github/PULL_REQUEST_TEMPLATE.md` (what and why, how it was tested).
