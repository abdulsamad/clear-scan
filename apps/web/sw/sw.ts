// The service worker (ADR 46): after a first visit the site opens and converts with no network.
//
// What it keeps, and when it answers, is decided in rules.ts. In short: the page and everything Vite
// built are stored at install; the engine scripts and pdf.js data the app fetches later are stored the
// first time they are fetched; language models are left to core (it checks them, ADR 11). Anything
// else - the jsDelivr models, the usage beacon (ADR 13), every POST - is never touched.
//
// Built by vite/sw.ts into /sw.js, which fills in `__BUILD__`.

import {
  engineToCarryOver,
  isImmutable,
  isStaleRuntimeEntry,
  RUNTIME_CACHE,
  route,
  SHELL_PREFIX,
  staleShellCaches,
} from './rules.ts';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD__: {
  /** Hash of the precache list, its contents and this worker's code: any change makes a new worker. */
  version: string;
  /** URL paths stored at install; `/` is the page. */
  precache: string[];
  /** `/lib/` folders this build still uses, whose runtime entries are kept. */
  libFolders: string[];
  /** The engine scripts in those folders (workers and core variants), stored when first fetched. */
  engine: string[];
};

const { version, precache, libFolders, engine } = __BUILD__;
const SHELL = `${SHELL_PREFIX}${version}`;
const precached = new Set(precache);

/**
 * Store the whole shell, or fail the install: a worker with half a shell would serve a page that
 * can't start. The browser tries again on a later visit. The mutable files (the page, manifest,
 * icons) skip the HTTP cache so the stored copy is the deployed one; the rest never change at their URL.
 */
async function precacheShell(): Promise<void> {
  const cache = await caches.open(SHELL);
  await cache.addAll(
    precache.map((path) => new Request(path, { cache: isImmutable(path) ? 'default' : 'reload' })),
  );
}

/**
 * Store this build's copy of each engine file an earlier build stored, or fail the install (rules.ts,
 * `engineToCarryOver`): a library update must not activate a worker that has no engine to offer.
 */
async function carryOverEngine(): Promise<void> {
  const runtime = await caches.open(RUNTIME_CACHE);
  const stored = (await runtime.keys()).map((request) => new URL(request.url).pathname);
  await runtime.addAll(engineToCarryOver(stored, engine));
}

/**
 * Drop what earlier builds left behind: their shell caches, and runtime entries of files this build
 * no longer uses. Only caches this worker creates are touched - never core's `tessdata_fast-*` models.
 */
async function cleanUp(): Promise<void> {
  for (const name of staleShellCaches(await caches.keys(), SHELL)) await caches.delete(name);
  const runtime = await caches.open(RUNTIME_CACHE);
  for (const request of await runtime.keys()) {
    if (isStaleRuntimeEntry(new URL(request.url).pathname, precached, libFolders)) {
      await runtime.delete(request);
    }
  }
}

/**
 * A page load: the network first, so a deploy shows at once; the stored page when the network fails
 * or the server answers with an error of its own (5xx).
 */
async function networkFirst(request: Request): Promise<Response> {
  const stored = () => caches.match('/', { cacheName: SHELL });
  let response: Response;
  try {
    response = await fetch(request);
  } catch (error) {
    const page = await stored();
    if (page) return page;
    throw error;
  }
  return (response.status >= 500 && (await stored())) || response;
}

/**
 * A file of this build. These never change at their URL, so a stored copy is always right: try the
 * shell, then the runtime cache, then the network, keeping what the network returns (only a complete,
 * same-origin response, and only from the immutable folders).
 */
async function cacheFirst(event: FetchEvent): Promise<Response> {
  const { request } = event;
  for (const cacheName of [SHELL, RUNTIME_CACHE]) {
    const stored = await caches.match(request, { cacheName, ignoreVary: true });
    if (stored) return stored;
  }
  const response = await fetch(request);
  if (response.status === 200 && response.type === 'basic' && isImmutable(new URL(request.url).pathname)) {
    const copy = response.clone();
    event.waitUntil(
      caches
        .open(RUNTIME_CACHE)
        .then((cache) => cache.put(request, copy))
        .catch(() => {}), // storage full or blocked: the response itself is still returned
    );
  }
  return response;
}

self.addEventListener('install', (event) =>
  event.waitUntil(Promise.all([precacheShell(), carryOverEngine()])),
);

// No skipWaiting(): a new worker waits until no page is using the old one, so a job running in an
// open tab keeps the worker (and the files) it started with. claim() only brings pages that have no
// worker yet - the first visit - under this one, so they can store what they fetch from then on.
self.addEventListener('activate', (event) => event.waitUntil(cleanUp().then(() => self.clients.claim())));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const facts = {
    url: request.url,
    method: request.method,
    mode: request.mode,
    range: request.headers.has('range'),
  };
  const kind = route(facts, self.location.origin, precached);
  if (kind === 'navigate') event.respondWith(networkFirst(request));
  else if (kind === 'cached') event.respondWith(cacheFirst(event));
});
