// Downloads the benchmark corpus PDFs from the GitHub release and verifies their SHA-256s.
//   node tools/bench/fetch.ts            quick set (pull requests)
//   node tools/bench/fetch.ts --full     everything
// Needs the GitHub CLI (`gh`), authenticated, or GH_TOKEN in CI.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpusDir, manifestPath } from './paths.ts';

const full = process.argv.includes('--full');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  version: number;
  categories: { file: string; sha256: string; prFile: string; prSha256: string }[];
};
const tag = `bench-corpus-v${manifest.version}`;
const wanted = manifest.categories.flatMap((c) =>
  full
    ? [
        { file: c.file, sha256: c.sha256 },
        { file: c.prFile, sha256: c.prSha256 },
      ]
    : [{ file: c.prFile, sha256: c.prSha256 }],
);
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

mkdirSync(corpusDir, { recursive: true });
const missing = wanted.filter(
  (w) => !existsSync(join(corpusDir, w.file)) || sha256(join(corpusDir, w.file)) !== w.sha256,
);
for (const { file } of missing) {
  console.log(`downloading ${file}`);
  execFileSync('gh', ['release', 'download', tag, '--pattern', file, '--dir', corpusDir, '--clobber'], {
    stdio: 'inherit',
  });
}
for (const { file, sha256: expected } of wanted) {
  const actual = sha256(join(corpusDir, file));
  if (actual !== expected) throw new Error(`${file}: SHA-256 mismatch (expected ${expected}, got ${actual})`);
}
console.log(`corpus v${manifest.version}: ${wanted.length} files verified in ${corpusDir}`);
