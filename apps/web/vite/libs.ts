// Puts the runtime files the OCR pipeline loads by URL (workers, WebAssembly builds, pdf.js data,
// language models) under versioned folders in `public/lib/`, e.g. `/lib/pdfjs-dist@6.5.438/`.
// Versioned paths let `_headers` cache them for a year: an upgrade changes the URL.
//
// Language models are downloaded from the pinned tessdata_fast commit, checked against the SHA-256
// in the manifest, gzipped and cached in `.cache/` so repeat builds work offline.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import manifest from '../../../packages/core/src/langs/manifest.json' with { type: 'json' };

const repoRoot = join(import.meta.dirname, '../../..');
const coreModules = join(repoRoot, 'packages/core/node_modules');
const publicLib = join(import.meta.dirname, '../public/lib');
const cacheDir = join(repoRoot, '.cache/tessdata', manifest.commit);

const pkgDir = (name: string) => realpathSync(join(coreModules, name));
const version = (name: string): string =>
  JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8')).version;

/** Public URL prefixes, exposed to the app as `__LIBS__`. */
export const libs = {
  tesseract: `/lib/tesseract.js@${version('tesseract.js')}/`,
  tesseractCore: `/lib/tesseract.js-core@${version('tesseract.js-core')}/`,
  pdfjs: `/lib/pdfjs-dist@${version('pdfjs-dist')}/`,
  tessdata: `/lib/tessdata_fast@${manifest.commit.slice(0, 12)}/`,
};

function copyLibraries(): void {
  const out = (prefix: string, ...parts: string[]) => join(publicLib, prefix.replace('/lib/', ''), ...parts);
  const copy = (from: string, to: string) => {
    if (!existsSync(to)) cpSync(from, to, { recursive: true });
  };

  const tesseract = pkgDir('tesseract.js');
  copy(join(tesseract, 'dist/worker.min.js'), out(libs.tesseract, 'worker.min.js'));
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
  for (const [lang, { sha256 }] of Object.entries(manifest.models)) {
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
  return {
    name: 'clearscan-libs',
    async configResolved() {
      copyLibraries();
      await fetchModels();
    },
  };
}
