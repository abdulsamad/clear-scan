// Adds the "historical-1827" category to the corpus: real scanned pages of a public-domain book with
// human-validated transcriptions from English Wikisource. Run once after `pnpm bench:generate`:
//   node tools/bench/wikisource.ts
// Downloads page images and wikitext, converts the wikitext to plain ground truth, builds the PDFs,
// and adds the category to the corpus manifest.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { corpusDir, manifestPath, repoRoot, truthDir } from './paths.ts';

const FILE = '"The Mummy" Volume 1.djvu';
const COMMONS_HASH_PATH = '4/43';
/** Wiki page numbers of ordinary body-text pages (printed page = N - 14). */
const PAGES = [50, 20, 100, 200, 35, 65, 80, 120, 140, 160, 180, 220, 240, 260, 300];
const PR_PAGES = 4;
const IMAGE_WIDTH = 1280; // largest per-page thumbnail Wikimedia serves for this file
/** Assumed physical page width; only sets the PDF page size (the image keeps all its pixels). */
const PAGE_WIDTH_PT = 5 * 72;
const USER_AGENT = 'clearscan-benchmark/1 (open-source OCR accuracy benchmark)';
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cacheDir = join(repoRoot, '.cache/bench/wikisource');

/** Polite fetch: cached on disk, paced, and retried with backoff when Wikimedia rate-limits (429). */
async function fetchBytes(url: string): Promise<Uint8Array> {
  const cached = join(cacheDir, createHash('sha256').update(url).digest('hex'));
  if (existsSync(cached)) return new Uint8Array(readFileSync(cached));
  for (let attempt = 0; ; attempt++) {
    await sleep(2_000);
    const response = await fetch(url, { headers: { 'user-agent': USER_AGENT } });
    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(cached, bytes);
      return bytes;
    }
    if (response.status !== 429 || attempt >= 6) throw new Error(`${response.status} for ${url}`);
    const wait = Number(response.headers.get('retry-after')) || 10 * 2 ** attempt;
    console.log(`rate-limited; retrying in ${wait}s`);
    await sleep(wait * 1000);
  }
}

/** Unwrap `{{name|...}}` templates we understand; throw on anything unexpected. */
function expandTemplates(text: string): string {
  let previous = '';
  let t = text;
  while (t !== previous) {
    previous = t;
    t = t.replace(/\{\{([^{}]*)\}\}/g, (_, body: string) => {
      const [name = '', ...args] = body.split('|').map((s) => s.trim());
      switch (name.toLowerCase()) {
        case 'nop':
        case 'fs90/s':
        case 'fs90/e':
          return '';
        case 'fqm': // floating (hanging) quote mark
        case 'block center':
        case 'rh': // running header: left | centre | right
          return args.filter(Boolean).join(' ');
        case 'hws': // word hyphenated across the page end: the on-page fragment
          return `${args[0] ?? ''}-`;
        case 'hwe': // remainder at the start of the page
          return args[0] ?? '';
        case 'smaller':
        case 'larger':
        case 'sc':
        case 'small-caps':
        case 'x-smaller':
          return args.join('|');
        default:
          throw new Error(`unhandled template {{${name}}}`);
      }
    });
  }
  return t;
}

function wikitextToTruth(raw: string): { truth: string; quality: number } {
  const quality = Number(raw.match(/<pagequality level="(\d)"/)?.[1] ?? 0);
  const blocks = [...raw.matchAll(/<noinclude>([\s\S]*?)<\/noinclude>/g)].map((m) => m[1] ?? '');
  const header = expandTemplates((blocks[0] ?? '').replace(/<pagequality[^>]*\/>/, '')).trim();
  const body = raw.replace(/<noinclude>[\s\S]*?<\/noinclude>/g, '');
  const text = expandTemplates(body)
    .replace(/'''?/g, '')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .split('\n')
    .map((l) => l.replace(/^:+/, '').trim()) // ':' indents poem lines
    .filter(Boolean)
    .join('\n');
  return { truth: header ? `${header}\n${text}` : text, quality };
}

async function main() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const full = await PDFDocument.create();
  const quick = await PDFDocument.create();
  for (const doc of [full, quick]) {
    doc.setProducer(`ClearScan benchmark corpus v${manifest.version}`);
    doc.setCreator('tools/bench/wikisource.ts');
    doc.setCreationDate(FIXED_DATE);
    doc.setModificationDate(FIXED_DATE);
  }

  const truth: string[] = [];
  const sources: string[] = [];
  for (const [i, n] of PAGES.entries()) {
    const title = `Page:${FILE}/${n}`;
    const raw = new TextDecoder().decode(
      await fetchBytes(
        `https://en.wikisource.org/w/index.php?title=${encodeURIComponent(title.replace(/ /g, '_'))}&action=raw`,
      ),
    );
    const { truth: pageTruth, quality } = wikitextToTruth(raw);
    if (quality !== 4) throw new Error(`${title} is not validated (quality ${quality})`);
    const fileUrl = encodeURIComponent(FILE.replace(/ /g, '_'));
    const imageUrl = `https://upload.wikimedia.org/wikipedia/commons/thumb/${COMMONS_HASH_PATH}/${fileUrl}/page${n}-${IMAGE_WIDTH}px-${fileUrl}.jpg`;
    const jpg = await fetchBytes(imageUrl);

    for (const doc of i < PR_PAGES ? [full, quick] : [full]) {
      const image = await doc.embedJpg(jpg);
      const height = (PAGE_WIDTH_PT * image.height) / image.width;
      doc.addPage([PAGE_WIDTH_PT, height]).drawImage(image, { x: 0, y: 0, width: PAGE_WIDTH_PT, height });
    }
    truth.push(pageTruth);
    sources.push(`https://en.wikisource.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    console.log(`page ${n}: ${pageTruth.length} chars, validated`);
  }

  const id = 'historical-1827';
  const pdf = Buffer.from(await full.save());
  const prPdf = Buffer.from(await quick.save());
  writeFileSync(join(corpusDir, `${id}.pdf`), pdf);
  writeFileSync(join(corpusDir, `${id}.pr.pdf`), prPdf);
  writeFileSync(
    join(truthDir, `${id}.json`),
    `${JSON.stringify({ category: id, pages: truth, sources }, null, 2)}\n`,
  );
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  manifest.categories = manifest.categories.filter((c: { id: string }) => c.id !== id);
  manifest.categories.push({
    id,
    description: 'Real 1827 book scan (Wikisource-validated transcription)',
    source: `${FILE} on Wikimedia Commons; transcription by English Wikisource contributors`,
    file: `${id}.pdf`,
    bytes: pdf.length,
    sha256: sha(pdf),
    prFile: `${id}.pr.pdf`,
    prBytes: prPdf.length,
    prSha256: sha(prPdf),
  });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${id}: ${PAGES.length} pages, ${(pdf.length / 1e6).toFixed(1)} MB`);
}

await main();
