# Architecture

How ClearScan is built, the guarantees it keeps, and where each kind of growth (bigger files, more
languages, a second OCR engine, a command-line tool, more contributors) should land. Decisions are
recorded as ADRs in [`docs/adr/`](adr/); this document links to them rather than repeating them.

## 1. System at a glance

ClearScan is a **static website with no backend**. Everything - PDF parsing, rendering, OCR, rewriting
the PDF - runs in the visitor's browser.

```mermaid
flowchart LR
  user([User's PDF]) --> page

  subgraph browser [Browser tab]
    page[apps/web<br/>UI] --> core[packages/core<br/>ocrPdf]
    core --> pdfjs[pdf.js worker<br/>parse + render]
    core --> tess[Tesseract.js workers<br/>x cores-1, WebAssembly]
    core --> pdflib[pdf-lib<br/>rewrite PDF]
  end

  host[(Static host<br/>Cloudflare Pages)] -- "HTML, JS, /lib/ workers,<br/>wasm, 25 models" --> page
  cdn[(jsDelivr<br/>one pinned folder)] -. "optional: other<br/>language models" .-> core
  page --> out([Searchable PDF + .txt])
```

| Property                                               | How it is enforced                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDFs never leave the device                            | Nothing processes files off the device; the CSP (`apps/web/public/_headers`) allows `connect-src` only to the site, one pinned jsDelivr folder of models and the address page views are reported to (ADR 76). An e2e test asserts other hosts are blocked. All that is sent is a coarse, anonymous usage event (ADR 13) and page view reports (ADR 76), tested: neither holds a file name or text. |
| Page images are never modified                         | Only invisible-text operators are removed and a new text layer is overlaid. E2E and parity checks compare rendered pages.                                                                                                                                                                                                                                                                          |
| Accuracy cannot silently regress                       | PRs that touch OCR run the benchmark quick set against a committed baseline, and the full set runs weekly on `main` ([BENCHMARK.md](../BENCHMARK.md)).                                                                                                                                                                                                                                             |
| Third-party code and models are what we think they are | npm packages at exact versions with a lockfile; models checked against committed SHA-256s (ADR 11); the one outside script pinned by address and hash (ADR 76).                                                                                                                                                                                                                                    |

## 2. Repository map

```
packages/core/        OCR pipeline - no UI, no DOM at import time
  src/pipeline.ts       ocrPdf(): orchestration, progress, cancellation
  src/open.ts           opening a PDF (pdf-lib + pdf.js), shared by the pipeline and the preview
  src/images.ts         imagesToPdf(): JPEG, PNG and WebP images made into one PDF, own pixels, upright (ADR 50)
  src/xref.ts           pdf-lib load that resolves objects defined twice through the xref, as pdf.js does (ADR 19)
  src/encryption.ts     protected PDFs: decrypted on opening, with a typed password if they need one, encrypted
                        again on saving (ADR 35, 53; crypto.ts)
  src/unprotect.ts      removePassword(): the same PDF without the password it was opened with (ADR 82)
  src/pages.ts          the one page list: pdf.js's pages matched to pdf-lib's by object (ADR 20)
  src/preview.ts        openPreview(): page count, page images and text (laid out or read), sample pages to try (ADR 14, 42, 49)
  src/sample.ts         cuts chosen pages into a new PDF (pdf-lib copyPages)
  src/render.ts         pdf.js page -> RGB image at the scan's resolution or 300 dpi (ADR 38)
  src/clean.ts          Tesseract's copy of a page cleaned of specks, broken strokes closed on 1-bit scans (ADR 52);
                        counts the marks the size of writing on a page that read as empty (ADR 57)
  src/engine/tesseract.ts  everything Tesseract-specific (workers, PSM, deskew, faint ink, turned pages, recognise)
  src/engine/layer.ts   Tesseract's layer with right-to-left words in visual order (ADR 30)
  src/engine/arabic.ts  English , ; ? read in Arabic, Persian or Urdu text made Arabic ones (ADR 81)
  src/doubtful.ts       the words Tesseract was unsure of, and where they are on the page (ADR 68)
  src/prepare.ts        engine scripts and models fetched ahead with byte progress (download.ts: one transfer per URL)
  src/skew.ts           measures a page's tilt from its pixels, for tilts Tesseract misses (ADR 16)
  src/strip/            content-stream tokenizer that removes old hidden text (ADRs 15, 18, 32-34)
  src/graft.ts          places a text layer on a page (crop box, /Rotate, deskew)
  src/classify.ts       decides whether a page needs OCR (visible text vs. image coverage)
  src/compact.ts        shares identical fonts, removes unreachable objects before saving
  src/store.ts          saved page results (IndexedDB) so a job resumes after the tab closes; lists them (ADR 47)
  src/resume.ts         light entry point: list and forget saved jobs, no pdf.js or Tesseract (ADR 47)
  src/langs/            language catalog, model manifest (SHA-256s), verified loader
apps/web/             the website (Vite, plain TypeScript, no framework)
  src/main.ts           review cards, queue, progress, downloads
  src/name.ts           a file's name, cut in its middle where there is no room
  src/unlock.ts         the password field of a card whose PDF needs one (ADR 53)
  src/unprotect.ts      offers the PDF, or once converted its searchable copy, without that password (ADR 82)
  src/inputs.ts         what a drop becomes: a card per PDF, one for its images in name order (pure; ADR 50)
  src/review.ts         pages to try typed as ranges, tried (ADR 14, 36)
  src/compare.ts        the side-by-side dialog: a tried page, or a converted file's, its find box, zoom and doubtful words (ADR 36, 42-44, 49, 66-68, 70-72)
  src/find.ts           the find box's matching rules: case, NFKC, spaces, marks, CJK, right-to-left (pure; ADR 49)
  src/letters.ts        lays hidden OCR text over the print it stands for, by the ink of the page (ADR 74)
  src/pull.ts           pulling a sheet down to close it, on a phone (ADR 72)
  src/prism.ts          where the pointer is over a card, for the light on its edge (ADR 39)
  src/headline.ts       the headline's letters: a bad scan put straight, while there are no files (ADR 77)
  src/summary.ts        the summary of a finished file: figures, confidence chart, chosen page, size bars
  src/confidence.ts     below which confidence a page is worth checking; apart, as usage.ts needs it at load
  src/sample.ts         reads typed page ranges, and names the output files (ADR 36, 45)
  src/download.ts       saves one file made in the page
  src/save.ts           download all as a ZIP, save all to a folder: names, limits, streaming (ADR 45)
  src/languages.ts      language picker
  src/install.ts        offers the installed app: a line on one finished card, a link in the footer (ADR 75)
  src/star.ts           asks for a star on GitHub, once, from the tenth file on (ADR 78); ask.ts shows both lines
  src/usage.ts          anonymous usage counter: the one event, skipped under GPC (ADR 13)
  src/firstscreen.ts    glides the page when the first screen shrinks to make room for files (ADR 61)
  src/tabtitle.ts       a running job's progress in the tab's title (ADR 47)
  src/errors.ts         which errors people see, and the general message for the rest (ADR 25)
  src/assets.ts, dialog.ts, format.ts, wording.ts  small helpers: runtime file URLs, modals, figures, sentences
  src/theme.ts          the top bar's sun and moon button: the system's theme or the other one, kept per browser (ADR 56, 58)
  public/outside.js     loads Cloudflare's page view script, pinned, only on the live site; nothing needs it (ADR 76)
  public/theme-boot.js  applies the stored theme before the first paint (ADR 56)
  src/styles/           tokens.css (design tokens), base.css, components.css, guide.css, not-found.css
  src/fonts/            Inter, hosted here and preloaded by every page (ADR 73)
  vite/libs.ts          copies workers/wasm/models into versioned /lib/ folders
  vite/sw.ts            after the build: lists and hashes the files, compiles the service worker into /sw.js (ADR 46)
  vite/precache.ts      which built files the worker stores at install
  sw/sw.ts, sw/rules.ts the service worker, and its routing and clean-up decisions (pure; ADR 46)
  vite/seo.ts           sitemap.xml (every page), robots.txt and the home page's JSON-LD from brand.json (ADR 48)
  vite/pages.ts         the site's pages: build inputs, sitemap and dist check; puts partials/ in place (ADR 54)
  partials/             what every page shares: head, social tags and canonical link, top bar, footer
  404.html              the real 404 page: no script, noindex (ADR 48)
  <guide>/index.html    guides for searches people make: static, no script but the theme and the page view count (ADR 54, 56, 76)
  spikes/, bench/       dev-server-only harness pages (never in the build)
functions/api/event.ts  Cloudflare Pages Function: validates and stores the usage event (ADR 13)
wrangler.toml         Pages settings read by every Git build: output dir, Analytics Engine binding
brand.json            product name, tagline, links - single source (docs/RENAMING.md)
e2e/                  Playwright tests (Chromium, Firefox, WebKit) on synthetic PDFs
tools/bench/          accuracy benchmark: corpus generator, runner, scoring, report
tools/spikes/         M0 measurement spikes behind ADRs 4-9
tools/langs/          maintainer script that hashes every language model
scripts/              build checks (Cloudflare limits), notices, brand images, screenshots, the sample PDF
test/                 unit tests for code outside packages/ (the Pages Function)
patches/              pnpm patches to dependencies (currently one, see ADR 11)
```

**Dependency rule:** `apps/web` depends on `packages/core`; `packages/core` depends on nothing in the
repo. `tools/` may import from both. Nothing in `core` may touch `document`/`window` at import time -
browser-only things (canvas, `caches`, `crypto.subtle`) are used inside functions or injected.

`@clearscan/core` has three entry points: `.` (the full pipeline and `openPreview`, about 970 KB with
pdf.js and pdf-lib, loaded lazily on the first file), `./langs` (catalog only, safe on page load) and
`./resume` (list and forget saved work, about 3 KB, read at idle after load; ADR 47). The web app's
review and summary code loads the same way as the pipeline.

## 3. The pipeline

`ocrPdf(bytes, options)` in `packages/core/src/pipeline.ts` runs two phases (ADR 1):

```mermaid
sequenceDiagram
  participant UI as apps/web
  participant P as ocrPdf (main thread)
  participant J as pdf.js worker
  participant W as Tesseract workers (N)
  UI->>P: bytes, languages, signal
  P->>P: prepareEngine: engine scripts + models (fetch -> gunzip -> SHA-256 check -> cache)
  P->>P: pdf-lib load (editable output)
  P->>J: getDocument(copy of bytes)
  P->>W: start N workers with model bytes (PSM 3)
  loop each worker pulls the next page
    P->>J: operator list - real text already? then keep page as is
    P->>J: render page at its scan's resolution, or 300 dpi
    J-->>P: pixels
    P->>W: recognise (RGB image, dpi)
    W-->>P: text + text-only PDF layer + confidence + skew
    Note over P,W: a page that fails is kept as it was, its worker replaced (ADR 28)
  end
  Note over P: Phase 2 - assembly
  loop every page
    P->>P: strip old invisible text, overlay layer
  end
  P->>P: share identical fonts, remove unreachable objects
  P->>P: save, check not cancelled
  P-->>UI: PDF bytes, text, per-page confidence
```

Key details:

- **Downloads** (`prepare.ts`) come first: the Tesseract worker, the one tesseract.js-core build this
  CPU runs (relaxed-SIMD, SIMD or plain, picked on the main thread with the same probes tesseract.js
  uses, so the exact file is known in advance), the pdf.js worker, and the chosen language models,
  with combined byte progress. Scripts land in the HTTP cache, where the workers' own requests find
  them (and, once the service worker controls the page, in its cache: ADR 46); models are verified and
  kept in the Cache API. The web app runs the same step while idle as a
  preload (skipped for data saver and 2G), and again when the visitor picks new languages.
  `download.ts` shares one transfer per URL, so a job that starts mid-preload joins it instead of
  downloading twice.
- **Rendering** happens on the main thread (pdf.js needs a canvas) with `intent: 'print'` so it does not
  depend on `requestAnimationFrame`, which stops in background tabs. pdf.js's `onContinue` hook and a
  banded RGBA-to-RGB conversion yield to the browser between ~15 ms chunks (via `MessageChannel`, which
  hidden tabs do not throttle), keeping input responsive during a run. Images are passed to Tesseract as
  PPM (plain RGB): no alpha channel, no PNG encoding cost. They are passed as bytes, not a Blob: WebKit
  cannot read back the Blob of a large page (A1 and up, ~150 MB), ADR 8. A scan is drawn at its own
  resolution, pixel for pixel, and other pages at 300 dpi (ADR 38). A page too big for that is
  rendered at a lower resolution (only that page, with its real dpi passed to Tesseract): at most 50
  million pixels, and at most 32767 pixels a side, the largest image Tesseract accepts (a long receipt or
  strip).
- **Cleaning** (`clean.ts`, ADR 52) changes that image, which is only Tesseract's copy: specks are
  painted over with the paper beside them (ink blobs of up to 4 pixels at 200 dpi, scaled by area; near
  the text, only those small for its own strokes, so dots stay), and on a black-and-white page (a 1-bit
  scan, as drawn) one-pixel gaps in strokes are closed. It is best effort: a page it fails on is read as
  it is. Tesseract tells ink from paper by the paper around it (Sauvola), so text in a shadow or on
  darker paper is not lost.
- **Recognition** uses Tesseract's own text-only PDF renderer, so word positions, spacing and copy/paste
  order match what desktop tools produce. Page segmentation mode 3 is set explicitly (ADR 10). With
  `rotateAuto`, Tesseract measures the text's tilt while finding lines and, from about 0.3 degrees, reads a
  copy of the image rotated straight around its centre (same size); the angle comes back as the page's
  `skew` (ADR 6). Only that copy is rotated, never the page. Tesseract finds the tilt only up to about
  4 degrees reliably and reads steeper pages as empty; a page with fewer than 3 words therefore has its
  tilt measured from its pixels (`skew.ts`, Leptonica's projection method) and, if Tesseract missed one,
  is read again from a copy turned by that angle (ADR 16). If it still has fewer than 3 words but at
  least 20 marks the size of writing (`marksOfWriting` in `clean.ts`: ink blobs as tall and wide as
  letters or words, a tenth darker than the paper around them), its ink may be too faint for Tesseract
  to tell from the paper: it is read once more with ink taken from much closer to the paper's grey
  (Sauvola's k 0.1 instead of 0.34, for that reading only), and that reading is kept by the same rule
  if it also accounts for the marks. A page nothing is read on, marks and all, is marked `unreadInk`,
  and the summary lists it as worth checking; a blank page has no such marks (ADR 57). A page read
  with a mean confidence under 50 may be sideways or upside down: it is read quickly at 150 dpi in each
  quarter turn and in full in the one Tesseract trusts most, kept if it reads better (ADR 7); a page of
  fewer than 20 words only if Tesseract trusts that reading outright, at 50 or more (ADR 57). The layer
  of a page read turned `rotation` degrees clockwise is placed as if the page had that much more `/Rotate`.
  Last, if a line came out empty, the marks of writing outside every word read are counted: with 25 or more,
  and 5% of the page's, layout analysis has dropped lines, as small or smeared print makes it do (ADR 65).
  Such a page, or any with 10 empty lines, is read again with one grey for ink (Otsu). If that has at most
  half the empty lines, and neither loses many words nor is trusted clearly less, it is read once more as one
  block of text, which is kept if the words are in the same order: in columns they aren't (ADR 69).
  Tesseract writes right-to-left words mirrored, which viewers copy backwards; `engine/layer.ts` writes
  them in visual order over the same boxes, as other PDFs do (ADR 30).
- **Stripping** (`strip/tokenizer.ts`) is a small PDF content-stream tokenizer: it drops `Tj`, `TJ`, `'`
  and `"` (with their operands) while text render mode is 3, tracking `q`/`Q`, strings, hex strings,
  dictionaries and inline images. It also cleans Form XObjects, copy-on-write: a cleaned form is a new
  object made once and shared by every OCR'd page that draws it; the original stays for pages kept as is
  and is dropped if nothing draws it any more (ADR 17). It never changes what the page looks like (ADR
  15): a dropped text object keeps the state set inside it, invisible text that visible text continues
  from stays, PNG/TIFF predictors are undone (`strip/predictor.ts`), and when unsure (an inline image's
  end, an unsupported predictor, a rewrite whose non-text operators differ) the stream is left as it is.
  Forms are cleaned at any depth, and text a form shows in the render mode it inherits is stripped when
  every use draws it invisibly (`strip/page.ts`, ADR 18). Annotation appearances on a read page are cleaned
  the same way, unless a page kept as is shows the annotation too (ADR 32). Visible text the page draws before an
  opaque image that covers the whole page goes too (ADR 33), and so does clip-only text (mode 7) whose
  clip nothing is painted through (ADR 34).
- **Classification** (`classify.ts`) reads pdf.js's operator list (cached, reused by rendering): a page
  with at least 50 visible glyphs and under 50% image coverage already has real text and is kept untouched
  unless `forceOcr` is set (ADR 12). It and rendering read the page the same way, without form fields
  (`READ_ANNOTATIONS`, ADR 26), so the operator list stays shared. A page with real text over a
  full-page image is read, then kept as is if at least 80% of what OCR read is text it already shows
  (`repeatsVisibleText`, ADR 29).
- **Compaction** (`compact.ts`): empty text objects and dead fonts are removed while stripping; before
  saving, all text layers share one glyph-less font and unreachable objects are deleted (ADR 12). The
  output is saved with object streams, except for PDF/A-1 files (`saveCompact`, ADR 24).
- **Placement** (`graft.ts`) maps the layer, recognised in displayed orientation, back to unrotated user
  space for `/Rotate` 0/90/180/270. It covers the area pdf.js renders (the CropBox clipped to the
  MediaBox, with pdf.js's defaults for missing or unusable boxes), read by pdf.js's rules rather than
  pdf-lib's (ADR 21). A layer read from a straightened copy is first turned back by its `skew` around its
  centre, so the words sit on the tilted scan (ADR 6). Quarter turns are written exactly (0, 1, -1, not
  pdf-lib's 6e-17): pdf.js takes anything else for tilted text and splits its lines word by word (ADR 37).
  Before it is cleaned, the page gets its own
  `/Resources` and `/XObject` dictionaries and `/Contents` array (shallow copies): cleaning repoints its
  forms and pdf-lib adds the layer to whatever the page uses, and pages often share these, so other pages
  (kept ones included) would change and the next page's clean-up would strip this page's new layer
  (ADR 17).
- **Pages** (`pages.ts`): preview, recognition and assembly (form analysis included) share one page list, pdf.js's, with each page
  matched to pdf-lib's copy by object reference, never by number: the two read a damaged page tree
  differently (a page without `/Type`, one listed twice, a loop). A page listed twice gets one layer
  (ADR 20). A `/Parent` loop is cut once each page on it holds what pdf.js inherits for it (ADR 27).
- **Cancellation**: terminating a Tesseract worker leaves its job unresolved, so every wait races
  against an abort promise; cancellation is checked again after saving. Workers are stopped with
  `stopWorker`, and `recognize` sends nothing to a stopped one: tesseract.js would turn that call into
  an unhandled rejection.
- **Errors** (ADR 25): a failure written for people is an `OcrError` (plain English, the library's error
  in `cause`); the web app shows only those and logs everything else behind a general message.

Images become a PDF first (ADR 50): those added together make one card, and `imagesToPdf` makes them
one PDF in the background, a page per image in name order, each image's own pixels drawn upright at
the resolution it records (else 300 dpi), a JPEG's EXIF left out. From there it is a PDF like any other, for the preview, the
pipeline and resume (the same images make the same bytes).

Before converting, a dropped file waits on a review card (ADR 14). `openPreview` opens it the same way
(`open.ts`) and cuts the pages the visitor types as ranges into a small PDF that the unchanged `ocrPdf`
reads with `resume: false` (each copied page keeps only the images it draws). Nothing is drawn until a
try has finished; `openResult` then opens the searchable sample with pdf.js, and each tried page is shown
as scanned beside the sample's page, both with pdf.js's selectable text layer (ADR 36, 42).
Only one preview is open at a time; starting a conversion closes it, and the conversion waits until its
copies of the file are released. After converting, the same comparison opens on a finished card's file
and its output (`openPreview` and `openResult` again, on request, released when it closes; ADR 44).
Its find box searches both sides: the page shown in its text layers, the other pages in the same text
read without layout (`PageViews.readText`), in the background from the first query (ADR 49). Both sides zoom
and scroll as one, and the page shown is drawn again at the size it is zoomed to (ADR 67, 70, 71). The words the OCR
was unsure of are marked on the result, to step through: `doubtful.ts` keeps those Tesseract trusts less
than 80, with their place on the page as shown (ADR 68).

## 4. Assets, caching and deployment

- npm packages ship the runtime files (workers, WebAssembly cores, pdf.js data). `vite/libs.ts` copies
  them into `/lib/<package>@<version>/`; patched packages also get a content hash in the folder name.
  Vite's own output is content-hashed under `/assets/`. Both are served `Cache-Control: immutable` for a
  year, so **any change to a file must change its URL** - never overwrite a versioned folder.
- Language models: 25 hosted ones are downloaded at build time from the pinned tessdata_fast commit,
  verified and gzipped into `/lib/tessdata_fast@<commit>/`. In the browser they are cached with the
  Cache API in a bucket named after the commit, and re-verified on every load.
- **Offline (ADR 46):** a service worker at `/sw.js` (no-cache; built from `apps/web/sw/` by
  `vite/sw.ts`, which injects the precache list and a version hash of it) keeps the page, everything
  under `/assets/` and pdf.js's data (about 4.5 MB, `app-shell-<version>`), and stores the engine
  scripts when first fetched (`app-runtime`). Page loads go network first, falling back to the stored
  page; files under `/assets/` and `/lib/` go cache first. Language models, other origins, `/api/event`,
  non-GETs and range requests are never intercepted. No `skipWaiting()`: a new worker waits until no tab
  uses the old one, so a running job keeps its files. It registers only in production builds, while
  idle. The manifest also registers the installed app as a handler for PDFs and JPEG, PNG and WebP
  images (`file_handlers`, `launch_handler`; ADR 50); the page adds files from `launchQueue` as a drop does.
- The site is a static folder (`apps/web/dist`, ~270 files, ~54 MB). `scripts/check-dist.ts` enforces
  Cloudflare Pages limits (20,000 files, 25 MiB per file). Deploy: every push to `main` is built and
  deployed by Cloudflare Pages' Git integration, which reads `wrangler.toml` and `functions/` from the
  repository root. The site is served at `clearscan.abdulsamad.dev` (canonical; `brand.json`
  `siteUrl`). `clearscan-ocr.pages.dev` answers with a 301 to it, keeping path and query, through
  a Cloudflare Bulk Redirect on the account (not in this repository); preview deployments are not
  redirected.
- `vite/seo.ts` generates `sitemap.xml` and `robots.txt` into `dist/` from `brand.json`, and `apps/web/404.html`
  is a second page: with a top-level `404.html` Cloudflare Pages answers unknown paths with status 404;
  without one it serves `index.html` with 200 for all of them. `check-dist.ts` fails if any of the three is
  missing (ADR 48), or any page in `vite/pages.ts`, or if a page doesn't name itself as canonical (ADR 54).
- The guides (`/make-scanned-pdf-searchable/`, `/fix-bad-ocr-pdf/`, `/ocr-hindi-pdf/`,
  `/ocr-password-protected-pdf/`, `/remove-password-from-pdf/`) are static pages with no script but the theme (ADR 56) and the page view count (ADR 76). Only `/` works offline:
  the service worker answers navigations to it alone. `/?lang=hin,eng` opens the tool with those languages
  for one visit (ADR 54).

## 5. Quality system

| Layer                       | What it catches                                                                                            | Where                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Type checking (strict)      | API misuse, nulls                                                                                          | `pnpm typecheck` (browser code, Node tools and tests have separate tsconfigs) |
| Unit tests (Vitest)         | Tokenizer edge cases, rotation math, model verification, scoring, the regression gate                      | `packages/core/test`, `apps/web/{test,vite}`, `tools/**/*.test.ts`            |
| E2E (Playwright, 3 engines) | The real app end to end: OCR, rotated and tilted pages, old-layer removal, cancel, languages, CSP blocking | `e2e/`                                                                        |
| Accuracy benchmark          | Recognition quality per category vs. a committed baseline and the native Tesseract CLI                     | `tools/bench/`, [BENCHMARK.md](../BENCHMARK.md)                               |
| Spikes                      | Measured feasibility before building (memory, storage, CSP, orientation...)                                | `tools/spikes/`, ADRs 4-9                                                     |

The benchmark runs in one pinned Chromium with the SIMD (not relaxed-SIMD) Tesseract core, because OCR
output depends slightly on the browser's image rasteriser (ADR 3). CI: `.github/workflows/ci.yml` (format,
typecheck, unit, build, e2e in Chromium; benchmark quick set on pull requests and direct pushes to `main`
that touch OCR, not again after a merge; e2e in all three browsers when started by hand) and
`full-benchmark.yml` (full benchmark + native reference, weekly and by hand).

Every published accuracy figure comes from the last accepted full run, `tools/bench/baseline-full-linux.json`: the
pages through `%BENCH_...%` placeholders, `BENCHMARK.md` and README through `pnpm bench:report`. The weekly run says what
changed, and `pnpm bench:update` publishes it through a pull request (ADR 80).

## 6. Performance envelope (measured)

| Scenario                                      | Number                                                                                       | Source      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------- |
| Throughput, 8-core Apple Silicon, visible tab | ~0.7-1 s per page (1,244 pages in ~15-25 min)                                                | M1 full run |
| Hidden or minimised tab                       | roughly 6x slower                                                                            | ADR 9       |
| Tilted pages (deskew)                         | about a third slower per tilted page; straight pages unchanged                               | ADR 6       |
| Steeply tilted pages (ADR 16 retry)           | one extra recognition plus measuring the tilt; pages with text unchanged                     | ADR 16      |
| Pages that read as empty (ADR 57)             | blank: counting marks only; with writing on them: one extra recognition                      | ADR 57      |
| Sideways or upside-down pages of a few words  | four quick readings and one in full, as for full pages (ADR 7)                               | ADR 57      |
| Pages with missed lines                       | one extra recognition; pages without an empty line only list their words' positions          | ADR 65      |
| Peak memory, 116 MB / 1,244-page PDF          | Chromium 1.05 GB, Firefox 1.76 GB, WebKit 1.96 GB (assembly, whole browser)                  | ADR 8       |
| Peak memory, 385 MB / 792-page PDF            | Chromium 1.64 GB, Firefox 2.03 GB, WebKit 3.34 GB                                            | ADR 8       |
| Saving page results to IndexedDB              | 0.24-1.1 ms per page (<0.2% of runtime)                                                      | ADR 4       |
| Output size                                   | usually smaller than the input: 116.1 MB journal -> 107.5 MB (was 142.4 MB before ADR 12)    | ADR 12      |
| Initial page load                             | ~60 KB compressed (HTML, JS, CSS) and a 50 KB font; the ~970 KB pipeline loads on first file | ADR 14      |

## 7. Scaling: where each kind of growth goes

### Bigger files (memory)

- **Today:** the whole PDF is held by pdf-lib (editable copy) and pdf.js (render copy); results are kept
  in memory until assembly. WebKit is the tightest (3.3 GB at 385 MB input).
- **Next:** write the output as an **incremental update** - append new content streams, one shared font
  and a new xref section to the original bytes - instead of re-serialising with pdf-lib (ADR 8). This
  removes the editable copy and the full re-save. Lives in a new `packages/core/src/save/` module; the
  `PageResult` contract does not change.
- **Then:** stream page results to IndexedDB as they finish (ADR 4) so memory no longer grows with page count.

### Long jobs (throughput and resilience)

- **Resume (done, ADR 4):** each finished page is saved to IndexedDB under a job key (file SHA-256 +
  model hashes + options + `PIPELINE_VERSION`); re-dropping the file restores saved pages and runs only the
  rest. Bump `PIPELINE_VERSION` in `store.ts` whenever a change would alter saved results. Never await
  `navigator.storage.persist()` - Firefox may never settle it.
- **Unfinished work is listed (ADR 47):** each job record also keeps the file's name, page count and
  languages, on this device only, so the page can show "Unfinished from earlier" with a Forget button per
  file. The list is read through `@clearscan/core/resume` at idle after load and again whenever a job
  ends; where IndexedDB fails, there is simply no list.
- **Background tabs:** browsers throttle hidden pages; the UI warns. Moving rendering into a worker
  (OffscreenCanvas) would reduce main-thread work but pdf.js's display layer depends on the DOM - spike first.
- **Parallelism:** worker count is `cores - 1` capped at 8 (`defaultWorkerCount`). Memory per worker is
  roughly 100-200 MB plus models x languages, so cap lower on low-memory devices before raising the cap.

### More languages and scripts

- Add hosted languages by editing `BUNDLED_LANGUAGES`; everything else already works through the CDN path.
- Before claiming support for a script, add a benchmark category for it (needs a suitable Noto font and
  public-domain text). Right-to-left and vertical text need their own categories.
- Changing the model set or commit: `tools/langs/hash-models.ts` (ADR 11), then re-run the benchmark.

### A second OCR engine

- Today `engine/tesseract.ts` is a module, deliberately without an interface (ADR 1). When a second
  engine lands, extract the interface from what both actually need - roughly
  `start(models) -> workers`, `recognise(image, dpi) -> { text, layerPdf | words, confidence }` - and have
  `pipeline.ts` depend on it.
- An engine that returns word boxes instead of a PDF layer needs a text-layer writer (glyphless font,
  one shared font object); that writer is also what the incremental-save work needs, so build it once.
- The benchmark is the acceptance test: a new engine ships only if it beats the baseline per category.

### New platforms (CLI, npm package)

- `packages/core` is already DOM-free at import time and takes a canvas factory, so a Node CLI needs a
  Node canvas implementation and pdf.js's Node build. Put it in `packages/cli`; publish `core` with real
  build output (`exports` currently point at TypeScript source, which only works inside this workspace).

### More contributors

- Conventions: Prettier formatting, strict TypeScript, tests next to the code they protect, an ADR for any
  decision someone could reasonably undo by accident.
- Brand, colours and motion are single-sourced (`brand.json`, `tokens.css`) so UI changes stay consistent.
- Keep `packages/core` free of UI concerns and of `document` at import time; keep `apps/web` free of
  PDF/OCR logic. The dependency rule in section 2 is the main thing to protect.

## 8. Invariants (do not break without an ADR)

1. No code path may send a user's file, its contents, its name, or anything that could identify it off
   the device. All that is sent is the coarse usage event of ADR 13 and the page view
   reports of ADR 76.
2. Visible page content and images are never modified.
3. Every downloaded model is verified against the committed SHA-256 before use.
4. Files under `/lib/` and `/assets/` are immutable at their URL.
5. Benchmark scores are compared only within one pinned browser and Tesseract core build.
6. Storage keys and caches are brand-neutral, so a rename never orphans user data.
7. Pages that already have real text are left untouched unless the user forces OCR.

## 9. Decision index

| ADR                                         | Decision                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| [1](adr/0001-recognition-assembly-split.md) | Recognition and assembly are separate phases; no engine interface yet    |
| [2](adr/0002-ocr-model.md)                  | tessdata_fast models, pinned by commit and hash                          |
| [3](adr/0003-rendering-determinism.md)      | OCR output depends on the browser rasteriser; pin it for benchmarks      |
| [4](adr/0004-resume-storage.md)             | IndexedDB for resume                                                     |
| [5](adr/0005-cdn-models-csp.md)             | Path-scoped CSP for CDN models                                           |
| [6](adr/0006-skew-correction.md)            | Deskew: read a straightened copy, turn the text layer back               |
| [7](adr/0007-orientation-retry.md)          | Sideways pages: low-confidence retry                                     |
| [8](adr/0008-large-file-memory.md)          | Memory on very large PDFs; incremental save planned                      |
| [9](adr/0009-background-throttling.md)      | Hidden-tab throttling: warn the user                                     |
| [10](adr/0010-page-segmentation-mode.md)    | Tesseract page segmentation mode 3                                       |
| [11](adr/0011-language-models.md)           | Language models: hosted + pinned CDN, hash-checked; Tesseract.js patch   |
| [12](adr/0012-output-quality.md)            | Smaller output, digital pages kept as is, confidence surfaced            |
| [13](adr/0013-anonymous-usage-counter.md)   | Anonymous usage counter: one coarse event per job, with rough quality    |
| [14](adr/0014-review-before-converting.md)  | Review before converting: try a few pages first; summary after           |
| [15](adr/0015-strip-visible.md)             | Stripping old text never changes what the page looks like                |
| [16](adr/0016-steep-tilt.md)                | Steep tilts: measure from the pixels when Tesseract reads nothing        |
| [17](adr/0017-kept-form.md)                 | Clean shared objects copy-on-write; kept pages draw the originals        |
| [18](adr/0018-hidden-text-in-forms.md)      | Hidden text in nested forms and inherited render modes                   |
| [19](adr/0019-dup-objects.md)               | Objects defined twice: pdf-lib uses the copy the xref points at          |
| [20](adr/0020-one-page-list.md)             | One page list: pdf.js's pages, matched to pdf-lib's copy by object       |
| [21](adr/0021-page-boxes.md)                | Text layer covers the area pdf.js renders, by pdf.js's box rules         |
| [24](adr/0024-object-streams.md)            | Save the output with object streams                                      |
| [25](adr/0025-error-messages.md)            | Error messages: only core's `OcrError`s are shown, the rest is logged    |
| [26](adr/0026-form-fields-not-read.md)      | Form fields are not read: OCR and classification skip their values       |
| [27](adr/0027-parent-loops.md)              | `/Parent` loops: pages get pdf.js's inherited values, the loop is cut    |
| [28](adr/0028-page-failures.md)             | A page that fails is kept as it was; the rest of the file is delivered   |
| [29](adr/0029-repeated-visible-text.md)     | A page whose OCR only repeats its visible text is kept as is             |
| [30](adr/0030-right-to-left-layer.md)       | Right-to-left words written in visual order, as other PDFs write them    |
| [31](adr/0031-vertical-models.md)           | Japanese and Traditional Chinese load their vertical models too          |
| [32](adr/0032-annotation-hidden-text.md)    | Old hidden text is removed from annotation appearances too               |
| [33](adr/0033-text-under-images.md)         | Text under an opaque full-page image is old hidden text too              |
| [34](adr/0034-clip-only-text.md)            | Clip-only text (mode 7) goes where its clip changes nothing              |
| [35](adr/0035-owner-password-files.md)      | Owner-password PDFs convert, and stay protected the same way             |
| [36](adr/0036-page-ranges-and-compare.md)   | Pages to try typed as ranges; results compared side by side              |
| [37](adr/0037-exact-quarter-turns.md)       | Text layers drawn with exact quarter turns; pdf.js keeps lines whole     |
| [38](adr/0038-scan-resolution.md)           | Scans read at their own resolution, not always 300 dpi                   |
| [39](adr/0039-motion-rules.md)              | Motion rules: purposeful, fast, transform and opacity, reduced = fades   |
| [40](adr/0040-noise-rows-kept.md)           | Rows of small specks kept, not dropped as noise: Arabic lines stay       |
| [41](adr/0041-show-where-files-went.md)     | Added files scrolled into view and glow once; Convert all beside them    |
| [42](adr/0042-original-text-selectable.md)  | The original in the comparison is as selectable as the file itself       |
| [43](adr/0043-page-menu-for-text-only.md)   | A right-click on a compared page opens a menu only for selected text     |
| [44](adr/0044-compare-after-converting.md)  | Compare pages after converting: same dialog, opened on demand            |
| [45](adr/0045-download-all.md)              | Download all as a ZIP (fflate, streamed), save all to a folder           |
| [46](adr/0046-offline-and-open-with.md)     | Offline after a first visit (service worker); installed app opens PDFs   |
| [47](adr/0047-unfinished-work.md)           | Unfinished files listed; tab progress, language hint, Cancel all         |
| [48](adr/0048-seo.md)                       | Sitemap, structured data, a real 404 page and a Questions section        |
| [49](adr/0049-find-in-the-comparison.md)    | One find box for both sides of the comparison, across every page         |
| [50](adr/0050-image-input.md)               | JPEG, PNG and WebP images in: one PDF of their own pixels, upright       |
| [51](adr/0051-non-latin-benchmark.md)       | Hindi, Urdu, Arabic and Chinese in the benchmark; no system fonts        |
| [52](adr/0052-noisy-scans.md)               | Specks cleaned from Tesseract's copy; ink told from paper locally        |
| [53](adr/0053-password-files.md)            | PDFs that need a password ask for it in their card; output keeps it      |
| [54](adr/0054-guides.md)                    | Guides for searches people make, linked from every page; static          |
| [55](adr/0055-faq-answers-grow.md)          | Questions' answers grow and shrink: the one size that animates           |
| [56](adr/0056-theme-toggle.md)              | A theme picker (Auto, Light, Dark), kept per browser                     |
| [57](adr/0057-faint-ink-short-turns.md)     | Faint ink read again; short pages tried turned; unread pages flagged     |
| [58](adr/0058-theme-button.md)              | A sun and moon button instead of the picker; the page crossfades         |
| [59](adr/0059-result-card.md)               | A finished card: files first, chart with the chosen page                 |
| [60](adr/0060-calmer-page.md)               | A still backdrop, a top bar that stays, facts as one quiet row           |
| [61](adr/0061-first-screen.md)              | The tool fills the first screen; the questions start below it            |
| [62](adr/0062-guides-layout.md)             | The guides look like the tool's page: intro, example, facts, two columns |
| [63](adr/0063-sample.md)                    | "Try a sample": six real scanned pages, never counted or saved           |
| [64](adr/0064-try-longer-files.md)          | Trying pages first is offered from six pages; shorter files just convert |
| [65](adr/0065-missed-lines.md)              | A page with missed lines is read again as one block; no 1 read as a pipe |
| [66](adr/0066-compare-on-a-phone.md)        | On a phone the comparison shows one side at a time, the result first     |
| [67](adr/0067-zoom-in-the-comparison.md)    | The comparison zooms, both sides as one, drawn again to stay sharp       |
| [68](adr/0068-doubtful-words.md)            | The comparison marks words the OCR doubted, and steps through them       |
| [69](adr/0069-one-grey-second-reading.md)   | A page whose layout broke up is read again with one grey for ink         |
| [70](adr/0070-zoom-glides.md)               | A zoom step in the comparison glides; a pinch follows the fingers        |
| [71](adr/0071-zoom-around-the-word.md)      | Zooming keeps the word being checked; arrows move over a zoomed page     |
| [72](adr/0072-comparison-inspector.md)      | The comparison laid out as an inspector: file, pages, tools, export      |
| [73](adr/0073-inter.md)                     | Inter for the site's text, hosted here and never from a font service     |
| [74](adr/0074-letters-over-the-print.md)    | In the comparison, hidden text is laid over the print it stands for      |
| [75](adr/0075-install-prompt.md)            | The installed app is offered once, after a good result, and never pushed |
| [76](adr/0076-page-views.md)                | Page views counted by one pinned Cloudflare script, never under GPC      |
| [77](adr/0077-headline-story.md)            | The headline shows a bad scan put straight and made searchable           |
| [78](adr/0078-asking-for-a-star.md)         | People who keep coming back are asked for a star, once                   |
| [79](adr/0079-example-on-the-home-page.md)  | The home page shows a line of text before and after                      |
| [80](adr/0080-published-figures.md)         | Accuracy figures come from one file, updated through a pull request      |
| [81](adr/0081-arabic-punctuation.md)        | English , ; ? after an Arabic letter become the Arabic marks             |
| [82](adr/0082-remove-password.md)           | A PDF opened with its password can be saved without it, when asked       |
