import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BUNDLED_LANGUAGES,
  DEFAULT_LANGUAGES,
  LANGUAGES,
  modelsFor,
  VERTICAL_MODELS,
} from '../src/langs/catalog';
import manifest from '../src/langs/manifest.json' with { type: 'json' };
import { allLanguages, languageInfo, MODEL_CDN_URL, modelUrl, verifyModel } from '../src/langs/models';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const models = manifest.models as Record<string, { sha256: string; bytes?: number; bundled?: boolean }>;

describe('language catalog and manifest', () => {
  it('names every model in the manifest, and hashes every catalogued language', () => {
    expect(Object.keys(models).sort()).toEqual(Object.keys(LANGUAGES).sort());
  });
  it('marks exactly the bundled languages as bundled', () => {
    const flagged = Object.entries(models)
      .filter(([, m]) => m.bundled)
      .map(([c]) => c)
      .sort();
    expect(flagged).toEqual([...BUNDLED_LANGUAGES].sort());
    expect(BUNDLED_LANGUAGES).toEqual(expect.arrayContaining([...DEFAULT_LANGUAGES]));
  });
  it('stores well-formed hashes and sizes', () => {
    for (const [code, m] of Object.entries(models)) {
      expect(m.sha256, code).toMatch(/^[0-9a-f]{64}$/);
      expect(m.bytes, code).toBeGreaterThan(10_000);
    }
  });
});

describe('model sources', () => {
  it('serves bundled models from the site and others from the pinned CDN folder', () => {
    expect(modelUrl('eng', '/lib/models/')).toBe('/lib/models/eng.traineddata.gz');
    expect(modelUrl('cym', '/lib/models/')).toBe(`${MODEL_CDN_URL}cym.traineddata`);
    expect(MODEL_CDN_URL).toBe(`https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@${manifest.commit}/`);
  });
  it('describes languages and rejects unknown codes', () => {
    expect(languageInfo('fra')).toMatchObject({ code: 'fra', name: 'French', bundled: true });
    expect(() => languageInfo('xx')).toThrow('Unknown language');
    expect(allLanguages().length).toBe(Object.keys(LANGUAGES).length);
  });
});

describe('verifyModel', () => {
  const data = new TextEncoder().encode('pretend model bytes');
  it('accepts matching bytes, plain or gzipped', async () => {
    expect(await verifyModel(data, sha(data))).toEqual(data);
    expect(await verifyModel(new Uint8Array(gzipSync(data)), sha(data))).toEqual(data);
  });
  it('rejects tampered or truncated bytes', async () => {
    const tampered = data.slice();
    tampered[0] = 0;
    expect(await verifyModel(tampered, sha(data))).toBeNull();
    expect(await verifyModel(data.subarray(0, 5), sha(data))).toBeNull();
  });
});

describe('modelsFor (ADR 31)', () => {
  it('loads Japanese and Traditional Chinese with their vertical models', () => {
    expect(modelsFor(['jpn'])).toEqual(['jpn', 'jpn_vert']);
    expect(modelsFor(['eng', 'chi_tra'])).toEqual(['eng', 'chi_tra', 'chi_tra_vert']);
  });
  it('leaves other languages, and a vertical model already chosen, as they are', () => {
    expect(modelsFor(['eng', 'chi_sim', 'kor'])).toEqual(['eng', 'chi_sim', 'kor']);
    expect(modelsFor(['jpn_vert', 'jpn'])).toEqual(['jpn_vert', 'jpn']);
  });
  it('hosts every paired vertical model with its language, so choosing it fetches nothing else', () => {
    for (const [code, vertical] of Object.entries(VERTICAL_MODELS)) {
      expect(BUNDLED_LANGUAGES, code).toContain(code);
      expect(BUNDLED_LANGUAGES, vertical).toContain(vertical);
    }
  });
});
