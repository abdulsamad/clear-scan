// Everything the OCR engine needs before it can read a page, downloaded in one step with combined
// byte progress. ocrPdf() runs it first; the web app also runs it while idle, as a preload, so the
// first file a visitor drops can start right away. Concurrent calls share transfers (download.ts).

import { type ByteProgress, fetchBytes } from './download';
import { coreScriptUrl } from './engine/tesseract';
import { modelsFor } from './langs/catalog';
import { type LoadedModel, languageInfo, loadModels } from './langs/models';
import { OcrError } from './open';
import type { OcrAssets } from './pipeline';

/**
 * Download (or find in the browser caches) the engine scripts and the given languages' models, a
 * language's vertical model included (`modelsFor`, ADR 31). Scripts land in the HTTP cache, where the
 * workers' own requests find them; models are verified and returned. `onProgress` reports bytes across
 * all of them.
 */
export async function prepareEngine(
  assets: OcrAssets,
  languages: readonly string[],
  onProgress?: (progress: ByteProgress) => void,
): Promise<LoadedModel[]> {
  const codes = modelsFor(languages);
  const scripts = [
    assets.tesseract.workerUrl,
    coreScriptUrl(assets.tesseract.coreUrl),
    assets.pdfjsWorkerUrl,
  ];
  // Seed every part with its expected size so the percentage doesn't jump as parts start.
  const parts = new Map<string, ByteProgress>();
  for (const url of scripts) parts.set(url, { loaded: 0, total: assets.sizes?.[url] ?? 0 });
  for (const code of codes) parts.set(`model:${code}`, { loaded: 0, total: languageInfo(code).bytes });
  const report = (key: string, progress: ByteProgress) => {
    parts.set(key, progress);
    if (!onProgress) return;
    let loaded = 0;
    let total = 0;
    for (const part of parts.values()) {
      loaded += part.loaded;
      total += part.total;
    }
    onProgress({ loaded, total });
  };

  try {
    const [models] = await Promise.all([
      loadModels(codes, assets.modelsUrl, (code, progress) => report(`model:${code}`, progress)),
      ...scripts.map((url) => fetchBytes(url, assets.sizes?.[url] ?? 0, (progress) => report(url, progress))),
    ]);
    return models;
  } catch (error) {
    // Offline, a dropped connection, an HTTP error or a model that failed its check: the details are
    // for the console; for people it is one step that can be retried.
    throw new OcrError(
      "Couldn't download the OCR engine. Check your internet connection, then try again.",
      'engine',
      { cause: error },
    );
  }
}
