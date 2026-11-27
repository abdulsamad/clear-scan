// Maintainers only, when changing the tessdata_fast commit: downloads every language model once and
// records its size and SHA-256 in packages/core/src/langs/manifest.json. The app checks downloads
// against these hashes (Subresource Integrity), so a changed or tampered file is rejected.
//   node tools/langs/hash-models.ts
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_LANGUAGES } from '../../packages/core/src/langs/catalog.ts';

const repoRoot = join(import.meta.dirname, '../..');
const manifestPath = join(repoRoot, 'packages/core/src/langs/manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  source: string;
  commit: string;
  models: Record<string, { sha256: string; bytes?: number; bundled?: boolean }>;
};
// osd/equ are not languages; frk is a symlink to deu_latf in the repo (served as 20 bytes of path text).
const EXCLUDED = new Set(['osd', 'equ', 'frk']);
const cacheDir = join(repoRoot, '.cache/tessdata', manifest.commit);
mkdirSync(cacheDir, { recursive: true });

const listing = execFileSync(
  'gh',
  [
    'api',
    `repos/tesseract-ocr/tessdata_fast/git/trees/${manifest.commit}`,
    '--jq',
    '.tree[] | select(.path | endswith(".traineddata")) | .path',
  ],
  { encoding: 'utf8' },
);
const codes = listing
  .split('\n')
  .filter(Boolean)
  .map((p) => p.replace('.traineddata', ''))
  .filter((c) => !EXCLUDED.has(c));

const models: typeof manifest.models = {};
for (const code of codes) {
  const file = join(cacheDir, `${code}.traineddata`);
  if (!existsSync(file)) {
    const url = `https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@${manifest.commit}/${code}.traineddata`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${code}: HTTP ${response.status}`);
    writeFileSync(file, new Uint8Array(await response.arrayBuffer()));
  }
  const data = readFileSync(file);
  models[code] = {
    sha256: createHash('sha256').update(data).digest('hex'),
    bytes: data.length,
    ...(BUNDLED_LANGUAGES.includes(code) ? { bundled: true } : {}),
  };
  console.log(`${code.padEnd(12)} ${(data.length / 1e6).toFixed(1)} MB`);
}
const previous = manifest.models.eng?.sha256;
if (previous && models.eng?.sha256 !== previous) throw new Error('eng hash changed unexpectedly');
manifest.models = models;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${codes.length} models hashed`);
