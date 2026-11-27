import { join } from 'node:path';

export const benchDir = import.meta.dirname;
export const repoRoot = join(benchDir, '../..');
export const corpusVersion = 1;
/** Generated corpus PDFs live outside git (published as a release asset, see BENCHMARK.md). */
export const corpusDir = join(repoRoot, '.cache/bench', `corpus-v${corpusVersion}`);
export const manifestPath = join(benchDir, `corpus-v${corpusVersion}.json`);
export const truthDir = join(benchDir, 'truth');
export const resultsDir = join(benchDir, 'results');
