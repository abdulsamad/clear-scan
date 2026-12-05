// The service worker's decisions, kept apart from the worker itself so unit tests can import them
// without a ServiceWorkerGlobalScope (ADR 46). Nothing here touches `self`, `caches` or `fetch`.

/** Prefix of the cache holding one build's app shell; the worker's version follows it. */
export const SHELL_PREFIX = 'app-shell-';
/** Cache for immutable files fetched after install (engine scripts, lazy chunks, pdf.js data). */
export const RUNTIME_CACHE = 'app-runtime';

/** Just what the routing decision looks at, so tests need no `Request`. */
export interface RequestFacts {
  url: string;
  method: string;
  /** `request.mode`: 'navigate' for a page load. */
  mode: string;
  /** Whether the request carries a `Range` header. */
  range: boolean;
}

/**
 * - `navigate`: a page load. Network first, the cached page when the network fails.
 * - `cached`: a file of this build. Cache first, then the network.
 * - `null`: not the worker's business; it does not call `respondWith`, so the browser behaves exactly
 *   as it would without a worker.
 */
export type Route = 'navigate' | 'cached' | null;

/** Language models: core keeps them, checked against their hashes, in its own cache (ADR 11). */
const MODEL_FOLDER = /^\/lib\/tessdata_fast@[^/]+\//;
/** Folders whose files never change at their URL (invariant 4). */
const IMMUTABLE_FOLDER = /^\/(assets|lib)\//;

/**
 * The path as the server resolves it: escapes decoded and repeated slashes collapsed, so a spelling
 * such as `/lib/tessdata_fast%40x/` or `/lib//tessdata_fast@x/` is still seen as the model folder.
 */
function resolved(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a malformed escape: test the path as written
  }
  return path.replace(/\/{2,}/g, '/');
}

/** Is this a file that can be stored for good: under `/assets/` or `/lib/`, and not a model? */
export function isImmutable(pathname: string): boolean {
  const path = resolved(pathname);
  return IMMUTABLE_FOLDER.test(path) && !MODEL_FOLDER.test(path);
}

/**
 * Which requests the worker answers, and how. Only same-origin GETs without a `Range` header are
 * ever answered: a cross-origin model, the usage beacon (`POST /api/event`, ADR 13) and everything
 * else go to the network untouched, so the worker can never hold, queue or replay what a visitor sends.
 * `precached` is the build's precache list (paths), for the few mutable files of the shell
 * (manifest, icons) that live outside the immutable folders.
 */
export function route(request: RequestFacts, origin: string, precached: ReadonlySet<string>): Route {
  if (request.method !== 'GET' || request.range) return null;
  const url = new URL(request.url);
  if (url.origin !== origin) return null;
  if (request.mode === 'navigate') return url.pathname === '/' ? 'navigate' : null;
  // The page is stored for loads of it, never as the answer to a fetch of `/`.
  if (url.pathname === '/' || MODEL_FOLDER.test(resolved(url.pathname))) return null;
  return isImmutable(url.pathname) || precached.has(url.pathname) ? 'cached' : null;
}

/** `/lib/<package>@<version>/<file>`: the package and the file, whatever the version. */
const LIB_FILE = /^\/lib\/([^@/]+)@[^/]+\/(.+)$/;
const libFile = (path: string) => {
  const match = LIB_FILE.exec(path);
  return match ? `${match[1]}/${match[2]}` : null;
};

/**
 * The engine files a new worker must store at install: this build's copy of each one an earlier build
 * stored (the same package and file, at another version). Otherwise an update that moves a library to
 * a new folder could activate offline, clean up the old engine and leave nothing to convert with. A
 * visitor who never stored the engine (only a first job or the preload stores it) gets nothing extra.
 * `stored` are the runtime cache's paths, `engine` this build's engine files.
 */
export function engineToCarryOver(stored: readonly string[], engine: readonly string[]): string[] {
  const have = new Set(stored);
  const had = new Set(stored.map(libFile));
  return engine.filter((path) => !have.has(path) && had.has(libFile(path)));
}

/** The shell caches an update leaves behind: this worker's own, from other builds. Nothing else. */
export function staleShellCaches(names: readonly string[], current: string): string[] {
  return names.filter((name) => name.startsWith(SHELL_PREFIX) && name !== current);
}

/**
 * Whether a runtime-cache entry belongs to an earlier build: under `/assets/` or `/lib/` but neither a
 * file of this build nor in a `/lib/` folder it still uses. Without this, every upgrade of a library
 * would leave the old engine (several MB) in the visitor's storage for good.
 */
export function isStaleRuntimeEntry(
  pathname: string,
  precached: ReadonlySet<string>,
  libFolders: readonly string[],
): boolean {
  return !precached.has(pathname) && !libFolders.some((folder) => pathname.startsWith(folder));
}
