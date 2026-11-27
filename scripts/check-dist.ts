// Fails the build if the site breaks Cloudflare Pages limits (20,000 files, 25 MiB per file).
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '../apps/web/dist');
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const files: { path: string; size: number }[] = [];
const walk = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else files.push({ path: relative(root, path), size: statSync(path).size });
  }
};
walk(root);

const tooBig = files.filter((f) => f.size > MAX_FILE_BYTES);
const largest = files.reduce((a, b) => (b.size > a.size ? b : a), { path: '-', size: 0 });
const totalMb = files.reduce((sum, f) => sum + f.size, 0) / 1e6;
console.log(
  `dist: ${files.length} files, ${totalMb.toFixed(1)} MB, largest ${largest.path} (${(largest.size / 1e6).toFixed(1)} MB)`,
);
if (files.length > MAX_FILES || tooBig.length) {
  for (const f of tooBig) console.error(`Too large for Cloudflare Pages: ${f.path} (${f.size} bytes)`);
  if (files.length > MAX_FILES) console.error(`Too many files: ${files.length} > ${MAX_FILES}`);
  process.exit(1);
}
