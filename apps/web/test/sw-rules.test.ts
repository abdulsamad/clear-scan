import { describe, expect, it } from 'vitest';
import {
  engineToCarryOver,
  isImmutable,
  isStaleRuntimeEntry,
  RUNTIME_CACHE,
  type RequestFacts,
  route,
  SHELL_PREFIX,
  staleShellCaches,
} from '../sw/rules';
import { precacheList } from '../vite/precache';

const ORIGIN = 'https://clearscan.example';
const PRECACHED = new Set(['/', '/assets/index-abc.js', '/manifest.webmanifest', '/icon-192.png']);

const request = (url: string, overrides: Partial<RequestFacts> = {}): RequestFacts => ({
  url: url.startsWith('http') ? url : `${ORIGIN}${url}`,
  method: 'GET',
  mode: 'cors',
  range: false,
  ...overrides,
});
const decide = (url: string, overrides: Partial<RequestFacts> = {}) =>
  route(request(url, overrides), ORIGIN, PRECACHED);

describe('route', () => {
  it('answers a page load network first, only for the page itself', () => {
    expect(decide('/', { mode: 'navigate' })).toBe('navigate');
    expect(decide('/?utm=x', { mode: 'navigate' })).toBe('navigate');
    expect(decide('/robots.txt', { mode: 'navigate' })).toBeNull();
    expect(decide('https://elsewhere.example/', { mode: 'navigate' })).toBeNull();
  });

  it('answers files under /assets/ and /lib/ cache first', () => {
    expect(decide('/assets/src-k2aIKRe8.js')).toBe('cached');
    expect(decide('/assets/index-abc.css', { mode: 'no-cors' })).toBe('cached');
    expect(decide('/lib/tesseract.js@7.0.0-fc2c42c7/worker.min.js', { mode: 'same-origin' })).toBe('cached');
    expect(decide('/lib/tesseract.js-core@7.0.0/tesseract-core-simd-lstm.wasm.js')).toBe('cached');
    expect(decide('/lib/pdfjs-dist@6.5.438/cmaps/UniJIS-UTF16-H.bcmap')).toBe('cached');
  });

  it('answers the shell files it stores outside those folders, and nothing else there', () => {
    expect(decide('/manifest.webmanifest')).toBe('cached');
    expect(decide('/icon-192.png')).toBe('cached');
    expect(decide('/social.png')).toBeNull();
    expect(decide('/robots.txt')).toBeNull();
  });

  it('answers the stored page only for loads of it, not for a fetch of `/`', () => {
    expect(decide('/')).toBeNull();
    expect(decide('/', { mode: 'no-cors' })).toBeNull();
  });

  it('leaves language models to core, which checks them before keeping them', () => {
    expect(decide('/lib/tessdata_fast@874164186573/eng.traineddata.gz')).toBeNull();
    expect(decide('/lib/tessdata_fast@874164186573/LICENSE')).toBeNull();
    // Even if a build ever listed one as part of the shell.
    const listed = new Set(['/lib/tessdata_fast@874164186573/eng.traineddata.gz']);
    const model = request('/lib/tessdata_fast@874164186573/eng.traineddata.gz');
    expect(route(model, ORIGIN, listed)).toBeNull();
  });

  it('leaves models alone however their path is spelled', () => {
    expect(decide('/lib/tessdata_fast%40874164186573/eng.traineddata.gz')).toBeNull();
    expect(decide('/lib//tessdata_fast@874164186573/eng.traineddata.gz')).toBeNull();
    expect(isImmutable('/lib/tessdata_fast%40874164186573/eng.traineddata.gz')).toBe(false);
    expect(isImmutable('//lib/tessdata_fast@874164186573/eng.traineddata.gz')).toBe(false);
  });

  it('never touches another origin, such as the jsDelivr models', () => {
    const cdn = 'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@874164186573/chr.traineddata';
    expect(decide(cdn)).toBeNull();
    expect(decide(`https://elsewhere.example${'/assets/index-abc.js'}`)).toBeNull();
    // A look-alike host or a path trick is not this origin.
    expect(decide(`${ORIGIN}.evil.example/assets/a.js`)).toBeNull();
    expect(decide(`${ORIGIN}/assets/../api/event`)).toBeNull();
  });

  it('never touches the usage beacon or any request that is not a plain GET', () => {
    expect(decide('/api/event', { method: 'POST' })).toBeNull();
    expect(decide('/api/event')).toBeNull();
    expect(decide('/assets/index-abc.js', { method: 'POST' })).toBeNull();
    expect(decide('/assets/index-abc.js', { method: 'HEAD' })).toBeNull();
    expect(decide('/', { mode: 'navigate', method: 'POST' })).toBeNull();
  });

  it('never touches a request for part of a file', () => {
    expect(decide('/lib/pdfjs-dist@6.5.438/wasm/jbig2.wasm', { range: true })).toBeNull();
    expect(decide('/', { mode: 'navigate', range: true })).toBeNull();
  });
});

describe('isImmutable', () => {
  it('is true for build output and libraries, false for models and everything else', () => {
    expect(isImmutable('/assets/index-abc.js')).toBe(true);
    expect(isImmutable('/lib/pdfjs-dist@6.5.438/pdf.worker.min.mjs')).toBe(true);
    expect(isImmutable('/lib/tessdata_fast@874164186573/eng.traineddata.gz')).toBe(false);
    expect(isImmutable('/')).toBe(false);
    expect(isImmutable('/manifest.webmanifest')).toBe(false);
    expect(isImmutable('/assetsx/a.js')).toBe(false);
  });
});

describe('staleShellCaches', () => {
  const current = `${SHELL_PREFIX}2b5c85584862`;

  it("selects only this worker's shell caches from other builds", () => {
    const names = [
      `${SHELL_PREFIX}0123456789ab`,
      current,
      `${SHELL_PREFIX}fedcba987654`,
      RUNTIME_CACHE,
      'tessdata_fast-874164186573',
    ];
    expect(staleShellCaches(names, current)).toEqual([
      `${SHELL_PREFIX}0123456789ab`,
      `${SHELL_PREFIX}fedcba987654`,
    ]);
  });

  it("never selects core's model caches or any cache the worker did not create", () => {
    const foreign = [
      'tessdata_fast-874164186573',
      'tessdata_fast-aaaaaaaaaaaa',
      'ocr-jobs',
      'workbox-precache-v2',
      'my-app-shell-1',
    ];
    expect(staleShellCaches([...foreign, RUNTIME_CACHE], current)).toEqual([]);
    expect(staleShellCaches([], current)).toEqual([]);
  });
});

describe('isStaleRuntimeEntry', () => {
  const libs = [
    '/lib/tesseract.js@7.0.0-fc2c42c7/',
    '/lib/tesseract.js-core@7.0.0/',
    '/lib/pdfjs-dist@6.5.438/',
  ];

  it('keeps the engine and pdf.js data of the current build, and its own files', () => {
    expect(
      isStaleRuntimeEntry('/lib/tesseract.js-core@7.0.0/tesseract-core-lstm.wasm.js', PRECACHED, libs),
    ).toBe(false);
    expect(isStaleRuntimeEntry('/lib/pdfjs-dist@6.5.438/pdf.worker.min.mjs', PRECACHED, libs)).toBe(false);
    expect(isStaleRuntimeEntry('/assets/index-abc.js', PRECACHED, libs)).toBe(false);
  });

  it('drops files of earlier builds: old chunks and old library versions', () => {
    expect(isStaleRuntimeEntry('/assets/index-old.js', PRECACHED, libs)).toBe(true);
    expect(
      isStaleRuntimeEntry('/lib/tesseract.js-core@6.9.0/tesseract-core-lstm.wasm.js', PRECACHED, libs),
    ).toBe(true);
    expect(isStaleRuntimeEntry('/lib/pdfjs-dist@6.4.0/pdf.worker.min.mjs', PRECACHED, libs)).toBe(true);
  });
});

describe('precacheList', () => {
  const pdfjs = '/lib/pdfjs-dist@6.5.438/';
  const files = [
    'index.html',
    '_headers',
    'robots.txt',
    'social.png',
    'manifest.webmanifest',
    'favicon.ico',
    'favicon.svg',
    'apple-touch-icon.png',
    'icon-192.png',
    'icon-512.png',
    'icon-mask.png',
    'theme-boot.js',
    'assets/index-abc.js',
    'assets/index-abc.css',
    'lib/pdfjs-dist@6.5.438/pdf.worker.min.mjs',
    'lib/pdfjs-dist@6.5.438/LICENSE',
    'lib/pdfjs-dist@6.5.438/wasm/jbig2.wasm',
    'lib/pdfjs-dist@6.5.438/wasm/LICENSE_JBIG2',
    'lib/pdfjs-dist@6.5.438/cmaps/H.bcmap',
    'lib/pdfjs-dist@6.5.438/standard_fonts/FoxitSerif.pfb',
    'lib/pdfjs-dist@6.5.438/iccs/CGATS001Compat-v2-micro.icc',
    'lib/pdfjs-dist@6.4.0/cmaps/H.bcmap',
    'lib/tesseract.js-core@7.0.0/tesseract-core-lstm.wasm.js',
    'lib/tesseract.js-core@7.0.0/tesseract-core-simd-lstm.wasm.js',
    'lib/tesseract.js@7.0.0-fc2c42c7/worker.min.js',
    'lib/tessdata_fast@874164186573/eng.traineddata.gz',
  ];

  it('lists the page, the build, the shell files and the current pdf.js data', () => {
    expect(precacheList(files, pdfjs)).toEqual([
      '/',
      '/apple-touch-icon.png',
      '/assets/index-abc.css',
      '/assets/index-abc.js',
      '/favicon.ico',
      '/favicon.svg',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-mask.png',
      '/lib/pdfjs-dist@6.5.438/cmaps/H.bcmap',
      '/lib/pdfjs-dist@6.5.438/iccs/CGATS001Compat-v2-micro.icc',
      '/lib/pdfjs-dist@6.5.438/standard_fonts/FoxitSerif.pfb',
      '/lib/pdfjs-dist@6.5.438/wasm/jbig2.wasm',
      '/manifest.webmanifest',
      '/theme-boot.js',
    ]);
  });

  it('leaves out the engine, the models, licenses, other pdf.js versions and unrelated files', () => {
    const list = precacheList(files, pdfjs);
    expect(
      list.filter((path) => /tesseract|tessdata|LICENSE|_headers|robots|social|6\.4\.0|worker/.test(path)),
    ).toEqual([]);
  });
});

describe('engineToCarryOver', () => {
  const engine = [
    '/lib/tesseract.js@7.1.0-aa/worker.min.js',
    '/lib/tesseract.js-core@7.1.0/tesseract-core-lstm.wasm.js',
    '/lib/tesseract.js-core@7.1.0/tesseract-core-simd-lstm.wasm.js',
    '/lib/pdfjs-dist@6.6.0/pdf.worker.min.mjs',
  ];

  it('stores the new version of each engine file the visitor had, and only those', () => {
    const stored = [
      '/assets/main-abc.js',
      '/lib/tesseract.js@7.0.0-fc/worker.min.js',
      '/lib/tesseract.js-core@7.0.0/tesseract-core-simd-lstm.wasm.js',
      '/lib/pdfjs-dist@6.5.438/pdf.worker.min.mjs',
    ];
    expect(engineToCarryOver(stored, engine)).toEqual([
      '/lib/tesseract.js@7.1.0-aa/worker.min.js',
      '/lib/tesseract.js-core@7.1.0/tesseract-core-simd-lstm.wasm.js', // the variant this browser used
      '/lib/pdfjs-dist@6.6.0/pdf.worker.min.mjs',
    ]);
  });

  it('fetches nothing already stored, or for a visitor who never stored the engine', () => {
    expect(engineToCarryOver(engine, engine)).toEqual([]);
    expect(engineToCarryOver([], engine)).toEqual([]);
    expect(engineToCarryOver(['/assets/main-abc.js'], engine)).toEqual([]);
  });
});
