// Makes the sample behind "Try a sample" (ADR 63): the first three pages of the benchmark's 1827 book
// scan ("The Mummy", Volume 1, public domain, from Wikimedia Commons), which have no text layer.
//   gh release download bench-corpus-v1 --pattern historical-1827.pr.pdf --dir .cache/bench/corpus-v1
//   node scripts/sample-pdf.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { corpusDir, repoRoot } from '../tools/bench/paths.ts';

const PAGES = [0, 1, 2];

const book = await PDFDocument.load(readFileSync(join(corpusDir, 'historical-1827.pr.pdf')));
const sample = await PDFDocument.create({ updateMetadata: false }); // no dates: the same file every time
sample.setTitle('The Mummy, Volume 1 (1827): three scanned pages');
for (const page of await sample.copyPages(book, PAGES)) sample.addPage(page);

const bytes = await sample.save();
writeFileSync(join(repoRoot, 'apps/web/public/sample-book-1827.pdf'), bytes);
console.log(`sample-book-1827.pdf: ${PAGES.length} pages, ${(bytes.length / 1e6).toFixed(2)} MB`);
