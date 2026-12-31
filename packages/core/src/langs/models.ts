// Language models: where each comes from, and loading them with integrity checks.
//
// Bundled models are served by the site itself (gzipped). Every other tessdata_fast language is
// fetched from jsDelivr, pinned to one tessdata_fast commit. Either way the bytes are checked
// against the SHA-256 in manifest.json before use, so a tampered or truncated file is rejected.

import { type ByteProgress, DownloadError, fetchBytes } from '../download';
import { BUNDLED_LANGUAGES, LANGUAGES } from './catalog';
import manifest from './manifest.json' with { type: 'json' };

export interface LanguageInfo {
  code: string;
  name: string;
  /** Size of the uncompressed model in bytes. */
  bytes: number;
  /** Served by the site itself; otherwise downloaded from jsDelivr. */
  bundled: boolean;
}

export interface LoadedModel {
  code: string;
  data: Uint8Array;
}

type ModelManifest = Record<string, { sha256: string; bytes?: number; bundled?: boolean }>;
const models = manifest.models as ModelManifest;

/** The only third-party URL core may contact. The CSP allows it, and what page views need (ADR 76). */
export const MODEL_CDN_URL = `https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@${manifest.commit}/`;
/** Cache API bucket; brand-neutral and versioned by model commit so renames never orphan data. */
const CACHE_NAME = `tessdata_fast-${manifest.commit.slice(0, 12)}`;

export function languageInfo(code: string): LanguageInfo {
  const name = LANGUAGES[code];
  const model = models[code];
  if (!name || !model) throw new Error(`Unknown language: ${code}`);
  return { code, name, bytes: model.bytes ?? 0, bundled: BUNDLED_LANGUAGES.includes(code) };
}

/** The committed SHA-256 of a language's model (identifies exactly which model produced a result). */
export function modelHash(code: string): string {
  const hash = models[code]?.sha256;
  if (!hash) throw new Error(`Unknown language: ${code}`);
  return hash;
}

export function allLanguages(): LanguageInfo[] {
  return Object.keys(models)
    .filter((code) => LANGUAGES[code])
    .map(languageInfo)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function modelUrl(code: string, bundledUrl: string): string {
  return languageInfo(code).bundled
    ? `${bundledUrl}${code}.traineddata.gz`
    : `${MODEL_CDN_URL}${code}.traineddata`;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function gunzipIfNeeded(data: Uint8Array): Promise<Uint8Array> {
  if (data[0] !== 0x1f || data[1] !== 0x8b) return data;
  const stream = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Unzips if gzipped, then returns the model only if its SHA-256 matches `expectedSha256`. */
export async function verifyModel(bytes: Uint8Array, expectedSha256: string): Promise<Uint8Array | null> {
  const data = await gunzipIfNeeded(bytes);
  return (await sha256Hex(data)) === expectedSha256 ? data : null;
}

const verified = (code: string, bytes: Uint8Array) => verifyModel(bytes, models[code]?.sha256 ?? '');

async function openCache(): Promise<Cache | null> {
  try {
    return 'caches' in globalThis ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null; // private windows, blocked storage: just download every time
  }
}

/**
 * Fetch, verify and cache the models for `codes`. Cached copies are re-verified on every load.
 * `onBytes` reports each model's download; a model already cached reports as fully loaded.
 */
export async function loadModels(
  codes: readonly string[],
  bundledUrl: string,
  onBytes?: (code: string, progress: ByteProgress) => void,
): Promise<LoadedModel[]> {
  const cache = await openCache();
  return Promise.all(
    codes.map(async (code) => {
      const url = modelUrl(code, bundledUrl);
      const cached = await cache?.match(url).catch(() => undefined);
      let data = cached ? await verified(code, new Uint8Array(await cached.arrayBuffer())) : null;
      if (data) {
        onBytes?.(code, { loaded: data.length, total: data.length });
      } else {
        // Expected size: the model itself. Bundled copies are gzipped, but tessdata_fast models
        // barely compress (eng: 1.92 MB -> 1.91 MB), so it is close enough for a progress bar.
        const bytes = await fetchBytes(url, languageInfo(code).bytes, (progress) =>
          onBytes?.(code, progress),
        ).catch((error: unknown) => {
          if (error instanceof DownloadError)
            throw new Error(
              `Could not download the ${languageInfo(code).name} model (HTTP ${error.status}).`,
            );
          throw error;
        });
        data = await verified(code, bytes);
        if (!data) throw new Error(`The ${languageInfo(code).name} model failed its integrity check.`);
        await cache?.put(url, new Response(bytes as Uint8Array<ArrayBuffer>)).catch(() => {});
      }
      return { code, data };
    }),
  );
}
