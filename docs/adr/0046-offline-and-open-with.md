# 46. Work offline after a first visit, and open PDFs from the file manager

Date: 2026-12-06 - Status: accepted

## Context

Everything ClearScan does happens on the device, yet the site stopped working the moment the network
did: the page, its code, the engine and pdf.js's data all came from the server on every visit, and the
HTTP cache is not a promise (it is evicted without notice, and a reload offline fails outright). A tool
whose point is that nothing leaves the computer should not need a connection to run.

Separately, an installed ClearScan (Chrome or Edge, "Install") was a window you had to drag files into.
The platform lets an installed app register as a handler for a file type, so a PDF can be opened with it
from the file manager.

The risk of the first is that a service worker sits between the page and the network. It must not become
a place where a visitor's file, or the usage event of ADR 13, can be held, queued or replayed
(invariant 1), must not weaken the model checks (invariant 3), must keep `/lib/` and `/assets/` immutable
at their URL (invariant 4), and must keep storage names brand-neutral (invariant 6).

## Decision

### What is stored, and why

- **At install (`app-shell-<version>`), about 3.9 MB in 201 files:** the page (`/`), every file Vite
  built under `/assets/` (1.0 MB: the app, the lazily loaded pipeline, review and summary code, styles),
  the manifest, favicons and app icons, and pdf.js's `wasm/`, `cmaps/`, `standard_fonts/` and `iccs/`
  (2.8 MB, without the licence files). pdf.js fetches those only when a PDF needs them. Left out, a
  scan that uses a CJK cmap or a JBIG2 or JPEG 2000 decoder would work online and fail offline, in a way
  a visitor cannot predict. The whole of `/lib/pdfjs-dist@x/` is 4.9 MB; its worker (2.1 MB) is an
  engine script and takes the runtime route below.
- **When first fetched (`app-runtime`):** same-origin GETs under `/assets/` and `/lib/` are answered
  cache first, then network, and a complete (status 200, same-origin) response is kept. This is how the
  three engine scripts (tesseract's worker, the one core variant this browser picks out of three, pdf.js's
  worker) are stored: by the idle preload. The core variants (about 11 MB for three, one is used) are not
  precached, as a browser needs only one of them. Because these files never change at their URL (invariant
  4), a stored copy is always right and nothing needs revalidating.
- **An update carries the engine over.** At install a new worker also stores its own copy of each engine
  file an earlier build stored (the same package and file at a new version, so only the core variant this
  browser uses), and fails the install if it can't. Otherwise an update that moves a library to a new
  folder could activate offline, clean up the old engine and leave nothing to convert with. A visitor
  who never stored the engine gets nothing extra.
- **On the first visit** the page is not yet controlled when the idle preload fetches the engine, so
  those fetches bypass the worker. When the worker takes the page over (`controllerchange`) the page
  runs the preload again, now through the worker, once the first download has finished (a download in
  progress can't be joined), so the files come from the browser's cache. It is best effort: the HTTP cache
  still holds a file the worker missed, and any later job fetches through the worker anyway.
- **Language models are left to core.** Core already keeps them in the Cache API (`tessdata_fast-<commit>`),
  after checking their SHA-256, and re-checks them on every load (ADR 11, invariant 3). The worker never
  answers `/lib/tessdata_fast@*/` so that 31 MB is not stored twice and the one verified copy stays the
  only one. The jsDelivr models are another origin and are not touched either. The build fails if the
  rule would ever answer the hosted model folder.

### What is not intercepted

The worker answers only same-origin `GET`s without a `Range` header: page loads of `/`, and files under
`/assets/`, `/lib/` and the few shell files (manifest, icons). Everything else gets no `respondWith`, so
the browser behaves exactly as it did before: cross-origin requests (jsDelivr models), `/api/event` (the
usage beacon, ADR 13), every non-GET, range requests, pages other than `/`, and fetches of `/` that are
not page loads. The worker therefore never sees, queues, stores or replays what a visitor sends, and
nothing about a file reaches a cache.
The routing decision is one pure function (`apps/web/sw/rules.ts`) that unit tests cover, including the
beacon, other origins, models and ranges. The CSP is unchanged: `worker-src 'self'` covers `/sw.js`,
`connect-src 'self'` covers its own fetches.

### Updates

- `/sw.js` is served `no-cache` (`_headers`) and unhashed: the browser finds a new worker by fetching it.
  Its version is a hash of the precache list, each listed file's contents and the worker's own source,
  so any change to the site or the worker is a new worker with a new cache. The list is injected at
  build time.
- **Page loads go network first**, so a deploy shows at once when online and an old `index.html` never
  points at assets the new build deleted. Only when the fetch fails, or the server answers with an error
  of its own (5xx), does the worker answer with the `/` it stored at install. A slow network is waited
  for: a timeout would show an older build while a newer one is on its way. That stored page and the
  assets it names belong to one build, so they stay consistent; the page is deliberately not refreshed
  from the network, which would pair a new page with files the shell does not hold.
- **No `skipWaiting()`; `clients.claim()` yes.** A new worker waits until no tab uses the old one. A
  conversion that is running holds its data in memory and has loaded its workers, but may still fetch a
  pdf.js cmap or decoder for a later page, or a lazily loaded chunk: if the worker changed under it and
  deleted the old shell cache, those files would come only from the network, where a deploy has already
  removed the old version's `/lib/` folder. Waiting means the job keeps the worker and the files it
  started with. The cost is that a new version applies from the first visit after every tab is closed;
  until then page loads still get the new page from the network, and assets are fetched and stored as
  needed. `claim()` runs at activation, which for an update only happens when no old-worker tab exists,
  so it only takes over pages that have no worker yet: the first visit. A page taken over mid-job loses
  nothing, since the worker answers from storage or passes the request on.
- **Clean-up on activation:** deletes this worker's own `app-shell-*` caches from other builds, and
  runtime entries under `/assets/` or `/lib/` that the build no longer uses (anything not in the precache
  list and not in a `/lib/` folder the build still names: the tesseract, tesseract-core and pdf.js
  folders). Without that rule an upgrade of a library leaves the old engine (several MB) behind for good.
  It never touches `tessdata_fast-*` or any cache the worker did not create.
- No worker is registered under `pnpm dev`, nor for a visitor who asked to save data or is on a very
  slow connection (the condition that already skips the preload): they asked not to have a few MB
  downloaded in the background. Registration is after load, while idle, errors are swallowed, and the
  site works as it always did without it. Once a worker is registered, the browser checks for updates on
  its own, so after a deploy it stores the new shell (mostly from the HTTP cache) even if the visitor has
  since started saving data.

### Cache names and the build

Cache names are brand-neutral (`app-shell-<version>`, `app-runtime`; invariant 6). The worker is
compiled from `apps/web/sw/sw.ts` by a plugin step (`apps/web/vite/sw.ts`) once Vite has written the
site, because it must be a classic script at the fixed name `/sw.js` and carry the precache list and
version of the finished build. A second Rollup input would have needed the list before it exists, and
emitted a module (not supported as a worker everywhere). The step is a small nested Vite build (IIFE).
The worker has its own tsconfig (WebWorker types, no DOM), covered by `pnpm typecheck`.

### Opening PDFs from the file manager

`manifest.webmanifest` gets `id`, `scope`, `file_handlers` (`application/pdf`, `.pdf`, action `/`) and
`launch_handler: { client_mode: "focus-existing" }`; the manifest is generated by
`scripts/brand-assets.ts`, which carries the same change. With `focus-existing`, files opened while a
window exists go to that window (which may be mid-conversion) instead of opening a second one. The page
sets a `launchQueue` consumer and turns the handles into `File`s for `addFiles`, the path a drop takes,
so they get a card, a review and the usual announcement. A launch without files is ignored; a file that
can no longer be read is skipped. It applies to the installed app on Chrome and Edge (desktop) only;
other browsers don't have `launchQueue` and nothing changes for them.

## Consequences

- A visitor's first visit downloads about 3.9 MB more (2.2 MB compressed), after the page is idle; the
  page itself is unchanged (about 0.6 KB more script, 0.2 KB compressed, for registration and the file handler).
- Offline, a language the visitor never used still needs the network (core's own cache, as before), and
  the error says so: "Couldn't download the OCR engine. Check your internet connection, then try again."
- Storage grows by about 3.9 MB for the shell plus the engine scripts (6 MB) once used, and by one
  replacement shell per update.
- A very long-open tab keeps the old worker, so its offline copy of the page is the old build until it
  closes. It stays internally consistent.
- Playwright's `page.route` does not see requests the worker answers. The existing tests that route
  or count requests still hold because they run on a first visit, or with the data saver on, when no
  worker controls the page yet. A test that needs strict control of the network after that should set
  `serviceWorkers: 'block'` and say why.
- `launchQueue` and installed-app launching cannot be driven by Playwright. `e2e/offline.spec.ts` stands
  in for the browser's `launchQueue`; the manifest entries and a real "Open with" need a manual check in
  Chrome or Edge.
- If a worker ever misbehaves, shipping a `/sw.js` that unregisters itself and clears `app-*` caches
  removes it from every visitor on their next visit.
