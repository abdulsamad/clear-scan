// Publishes the generated corpus to the GitHub release that `fetch.ts` downloads from.
// Maintainers only: node tools/bench/publish.ts
// Creates the release if it doesn't exist; otherwise uploads only files the release doesn't have yet
// (published categories are immutable, so existing assets are never replaced).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpusDir, manifestPath } from './paths.ts';

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  version: number;
  categories: { file: string; prFile: string }[];
};
const tag = `bench-corpus-v${manifest.version}`;
const files = manifest.categories.flatMap((c) => [c.file, c.prFile]);

let existing: string[] | null = null;
try {
  existing = execFileSync('gh', ['release', 'view', tag, '--json', 'assets', '--jq', '.assets[].name'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .split('\n')
    .filter(Boolean);
} catch {
  // release does not exist yet
}

if (existing === null) {
  execFileSync(
    'gh',
    [
      'release',
      'create',
      tag,
      ...files.map((f) => join(corpusDir, f)),
      '--title',
      `Benchmark corpus v${manifest.version}`,
      '--notes',
      `Accuracy benchmark corpus v${manifest.version}. See BENCHMARK.md; SHA-256s are in tools/bench/corpus-v${manifest.version}.json.`,
    ],
    { stdio: 'inherit' },
  );
} else {
  const published = existing;
  const missing = files.filter((f) => !published.includes(f));
  if (!missing.length) {
    console.log(`${tag}: all ${files.length} files already published`);
  } else {
    console.log(`${tag}: uploading ${missing.length} new files`);
    execFileSync('gh', ['release', 'upload', tag, ...missing.map((f) => join(corpusDir, f))], {
      stdio: 'inherit',
    });
  }
}
