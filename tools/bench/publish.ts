// Uploads the generated corpus to the GitHub release that `fetch.ts` downloads from.
// Maintainers only, once per corpus version: node tools/bench/publish.ts
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpusDir, manifestPath } from './paths.ts';

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  version: number;
  categories: { file: string; prFile: string }[];
};
const tag = `bench-corpus-v${manifest.version}`;
const files = manifest.categories.flatMap((c) => [c.file, c.prFile]).map((f) => join(corpusDir, f));
execFileSync(
  'gh',
  [
    'release',
    'create',
    tag,
    ...files,
    '--title',
    `Benchmark corpus v${manifest.version}`,
    '--notes',
    `Accuracy benchmark corpus v${manifest.version}. See BENCHMARK.md; SHA-256s are in tools/bench/corpus-v${manifest.version}.json.`,
  ],
  { stdio: 'inherit' },
);
