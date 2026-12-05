// Builds the service worker (ADR 46) into `dist/sw.js`: unhashed, because the browser finds updates
// by fetching that one URL (`_headers` serves it `no-cache`).
//
// Why a plugin step and not a second Rollup input: the worker must be a classic script at a fixed
// name, with the precache list and a version of it filled in from the finished build, which does not
// exist until Vite has written it. So once the bundle is on disk this lists the files, hashes them and
// compiles `sw/sw.ts` on its own (a small nested Vite build, IIFE) with those values.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type Plugin } from 'vite';
import { route } from '../sw/rules.ts';
import { libs } from './libs.ts';
import { precacheList } from './precache.ts';

const swDir = join(import.meta.dirname, '../sw');

/** Every file under `dir`, as paths relative to it with `/` separators. */
function walk(dir: string, prefix = ''): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(dir, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/**
 * Hash of what the worker stores and how it behaves: each precached file's path and contents, and
 * the worker's own source. Any change to the site, or to the worker, gives a new version, and with it a
 * new cache, so one build's files are never mixed with another's.
 */
function versionOf(outDir: string, precache: readonly string[]): string {
  const hash = createHash('sha256');
  for (const path of precache) {
    const file = path === '/' ? 'index.html' : path.slice(1);
    hash.update(`${path}\0${sha256(readFileSync(join(outDir, file)))}\n`);
  }
  for (const source of ['sw.ts', 'rules.ts']) hash.update(readFileSync(join(swDir, source)));
  return hash.digest('hex').slice(0, 12);
}

/** The worker compiled with the build's values filled in. */
async function compile(define: Record<string, string>): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    define,
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: join(swDir, 'sw.ts'), formats: ['iife'], name: 'sw', fileName: () => 'sw.js' },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((one) =>
    'output' in one ? one.output : [],
  );
  const chunk = outputs.find((output) => output.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The service worker produced no script');
  return chunk.code;
}

export function swPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'clearscan-sw',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    async closeBundle() {
      // Vite calls this when a build fails too; there is nothing to list then.
      if (!existsSync(join(outDir, 'index.html'))) return;
      const precache = precacheList(walk(outDir), libs.pdfjs);
      if (!precache.includes('/') || !precache.includes('/manifest.webmanifest'))
        throw new Error('The service worker would not store the page or the manifest');
      if (!precache.some((path) => path.startsWith(`${libs.pdfjs}cmaps/`)))
        throw new Error(`No pdf.js data found under ${libs.pdfjs} to store`);
      // Models are core's to cache, checked against their hashes: the worker must never answer them.
      if (
        route(
          { url: `http://x${libs.tessdata}eng.traineddata.gz`, method: 'GET', mode: 'cors', range: false },
          'http://x',
          new Set(precache),
        )
      )
        throw new Error('The service worker would answer language models');

      const libFolders = [libs.tesseract, libs.tesseractCore, libs.pdfjs];
      // The engine scripts: what the lib folders hold besides the precached pdf.js data and licences.
      const engine = walk(outDir)
        .map((file) => `/${file}`)
        .filter((path) => libFolders.some((folder) => path.startsWith(folder)))
        .filter((path) => !precache.includes(path) && !/\/LICENSE[^/]*$/.test(path));
      if (!engine.includes(`${libs.pdfjs}pdf.worker.min.mjs`))
        throw new Error(`No engine scripts found under ${libFolders.join(', ')}`);
      const values = { version: versionOf(outDir, precache), precache, libFolders, engine };
      writeFileSync(join(outDir, 'sw.js'), await compile({ __BUILD__: JSON.stringify(values) }));
    },
  };
}
