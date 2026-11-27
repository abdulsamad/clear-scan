// Puts the runtime files the OCR pipeline loads by URL (workers, WebAssembly builds, pdf.js data,
// language models) under versioned folders in `public/lib/`, e.g. `/lib/pdfjs-dist@6.5.438/`.
// Versioned paths let `_headers` cache them for a year: an upgrade changes the URL.
//
// Language models are downloaded from the pinned tessdata_fast commit, checked against the SHA-256
// in the manifest, gzipped and cached in `.cache/` so repeat builds work offline.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import manifest from '../../../packages/core/src/langs/manifest.json' with { type: 'json' };
import { MODEL_CDN_URL } from '../../../packages/core/src/langs/models.ts';

const repoRoot = join(import.meta.dirname, '../../..');
const coreModules = join(repoRoot, 'packages/core/node_modules');
const publicLib = join(import.meta.dirname, '../public/lib');
const cacheDir = join(repoRoot, '.cache/tessdata', manifest.commit);

const pkgDir = (name: string) => realpathSync(join(coreModules, name));
const version = (name: string): string =>
  JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8')).version;

/** Short content hash, so a patched file (see patches/) never reuses a cached URL. */
const contentHash = (file: string) =>
  createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 8);

// Apache-2.0 asks modified files to say so: this worker carries a one-line fix (see patches/).
const WORKER_NOTICE =
  '/* Modified: tesseract.js 7.0.0 with a fix for language objects in initialize(); see patches/tesseract.js@7.0.0.patch in the ClearScan repository. */\n';

/** Public URL prefixes, exposed to the app as `__LIBS__`. */
const prefixes = {
  // tesseract.js is patched (patches/tesseract.js@*.patch), so its folder also carries a content hash.
  tesseract: `/lib/tesseract.js@${version('tesseract.js')}-${contentHash(join(pkgDir('tesseract.js'), 'dist/worker.min.js'))}/`,
  tesseractCore: `/lib/tesseract.js-core@${version('tesseract.js-core')}/`,
  pdfjs: `/lib/pdfjs-dist@${version('pdfjs-dist')}/`,
  tessdata: `/lib/tessdata_fast@${manifest.commit.slice(0, 12)}/`,
};

const bytes = (file: string) => statSync(file).size;

/**
 * Exact byte size of each engine file the app downloads itself, keyed by public path, so download
 * progress can show a percentage: the host compresses these, so responses carry no usable length.
 */
const sizes: Record<string, number> = {
  [`${prefixes.tesseract}worker.min.js`]:
    Buffer.byteLength(WORKER_NOTICE) + bytes(join(pkgDir('tesseract.js'), 'dist/worker.min.js')),
  [`${prefixes.pdfjs}pdf.worker.min.mjs`]: bytes(join(pkgDir('pdfjs-dist'), 'build/pdf.worker.min.mjs')),
};
for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
  const file = `tesseract-core-${variant}.wasm.js`;
  sizes[`${prefixes.tesseractCore}${file}`] = bytes(join(pkgDir('tesseract.js-core'), file));
}

export const libs = { ...prefixes, sizes };

function copyLibraries(): void {
  const out = (prefix: string, ...parts: string[]) => join(publicLib, prefix.replace('/lib/', ''), ...parts);
  const copy = (from: string, to: string) => {
    if (!existsSync(to)) cpSync(from, to, { recursive: true });
  };

  const tesseract = pkgDir('tesseract.js');
  const worker = out(libs.tesseract, 'worker.min.js');
  if (!existsSync(worker)) {
    mkdirSync(out(libs.tesseract), { recursive: true });
    writeFileSync(worker, `${WORKER_NOTICE}${readFileSync(join(tesseract, 'dist/worker.min.js'), 'utf8')}`);
  }
  copy(join(tesseract, 'LICENSE.md'), out(libs.tesseract, 'LICENSE.md'));

  // LSTM-only builds; tesseract.js picks relaxed-SIMD, SIMD or plain at runtime.
  const core = pkgDir('tesseract.js-core');
  for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
    copy(
      join(core, `tesseract-core-${variant}.wasm.js`),
      out(libs.tesseractCore, `tesseract-core-${variant}.wasm.js`),
    );
  }
  copy(join(core, 'LICENSE'), out(libs.tesseractCore, 'LICENSE'));

  const pdfjs = pkgDir('pdfjs-dist');
  copy(join(pdfjs, 'build/pdf.worker.min.mjs'), out(libs.pdfjs, 'pdf.worker.min.mjs'));
  for (const dir of ['iccs', 'standard_fonts', 'cmaps']) copy(join(pdfjs, dir), out(libs.pdfjs, dir));
  // JPEG 2000, JBIG2 and colour decoders (QuickJS is only for form scripting, not shipped).
  for (const file of [
    'jbig2.wasm',
    'jbig2_nowasm_fallback.js',
    'openjpeg.wasm',
    'openjpeg_nowasm_fallback.js',
    'qcms_bg.wasm',
    'LICENSE_JBIG2',
    'LICENSE_OPENJPEG',
    'LICENSE_PDFJS_JBIG2',
    'LICENSE_PDFJS_OPENJPEG',
    'LICENSE_PDFJS_QCMS',
    'LICENSE_QCMS',
  ]) {
    copy(join(pdfjs, 'wasm', file), out(libs.pdfjs, 'wasm', file));
  }
  copy(join(pdfjs, 'LICENSE'), out(libs.pdfjs, 'LICENSE'));
}

async function fetchModels(): Promise<void> {
  mkdirSync(cacheDir, { recursive: true });
  const target = join(publicLib, libs.tessdata.replace('/lib/', ''));
  mkdirSync(target, { recursive: true });
  // tessdata_fast is Apache-2.0, the same license text tesseract.js-core ships.
  cpSync(join(pkgDir('tesseract.js-core'), 'LICENSE'), join(target, 'LICENSE'));
  // Only the bundled languages are hosted by the site; the rest are fetched from jsDelivr on demand.
  const bundled = Object.entries(
    manifest.models as Record<string, { sha256: string; bundled?: boolean }>,
  ).filter(([, model]) => model.bundled);
  for (const [lang, { sha256 }] of bundled) {
    const gz = join(target, `${lang}.traineddata.gz`);
    if (existsSync(gz)) continue;
    const cached = join(cacheDir, `${lang}.traineddata`);
    if (!existsSync(cached)) {
      const url = `https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@${manifest.commit}/${lang}.traineddata`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Downloading ${lang} model failed: HTTP ${response.status}`);
      writeFileSync(cached, new Uint8Array(await response.arrayBuffer()));
    }
    const data = readFileSync(cached);
    const actual = createHash('sha256').update(data).digest('hex');
    if (actual !== sha256)
      throw new Error(`${lang}.traineddata checksum mismatch: expected ${sha256}, got ${actual}`);
    writeFileSync(gz, gzipSync(data, { level: 9 }));
  }
}

export function libsPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'clearscan-libs',
    async configResolved(config) {
      outDir = join(config.root, config.build.outDir);
      copyLibraries();
      await fetchModels();
    },
    // Fill the CDN path into the security headers so the CSP can never drift from the pinned commit.
    closeBundle() {
      const headers = join(outDir, '_headers');
      if (!existsSync(headers)) return;
      const text = readFileSync(headers, 'utf8');
      if (!text.includes('%MODEL_CDN_URL%'))
        throw new Error('_headers is missing the %MODEL_CDN_URL% placeholder');
      writeFileSync(headers, text.replaceAll('%MODEL_CDN_URL%', MODEL_CDN_URL));
    },
  };
}
