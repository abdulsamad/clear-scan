// Adds the corpus categories of real scanned pages: public-domain scans from Wikimedia Commons with
// human-validated transcriptions from English Wikisource. Run after `pnpm bench:generate`:
//   node tools/bench/wikisource.ts                       every category
//   node tools/bench/wikisource.ts typescripts letters   only these
// Downloads page images and wikitext, converts the wikitext to plain ground truth, builds the PDFs,
// and adds the categories to the corpus manifest (in place, so their order stays).

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { corpusDir, manifestPath, repoRoot, truthDir } from './paths.ts';
import { wikitextToTruth } from './wikitext.ts';

const PR_PAGES = 4;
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

const underscored = (file: string) => file.replace(/ /g, '_');

/** The original file on Commons (its path is the MD5 of its name, as MediaWiki stores it). */
function commonsUrl(file: string): string {
  const name = underscored(file);
  const md5 = createHash('md5').update(name).digest('hex');
  return `https://upload.wikimedia.org/wikipedia/commons/${md5[0]}/${md5.slice(0, 2)}/${encodeURIComponent(name)}`;
}

/** One page: where its transcription is, and how to add its scan to a PDF. */
interface ScanPage {
  /** Wikisource page title, e.g. `Page:Book.djvu/50`. */
  title: string;
  /** The validated revision the truth is made from, so it can't change under the corpus. */
  revid: number;
  add(doc: PDFDocument): Promise<void>;
}

interface RealCategory {
  description: string;
  source: string;
  pages(): ScanPage[];
}

// historical-1827: a book scan, as Commons' page thumbnails (JPEG).
const MUMMY = '"The Mummy" Volume 1.djvu';
const MUMMY_HASH_PATH = '4/43';
/**
 * Wiki page numbers of ordinary body-text pages (printed page = N - 14), each with the revision whose
 * transcription the truth was made from.
 */
const MUMMY_PAGES: [page: number, revid: number][] = [
  [50, 9191692],
  [20, 9191633],
  [100, 9199241],
  [200, 13753977],
  [35, 9191657],
  [65, 9194487],
  [80, 9199202],
  [120, 9199310],
  [140, 9199400],
  [160, 9199444],
  [180, 9199507],
  [220, 13880284],
  [240, 9415778],
  [260, 9648539],
  [300, 9650041],
];
const MUMMY_IMAGE_WIDTH = 1280; // largest per-page thumbnail Wikimedia serves for this file
/** Assumed physical page width; only sets the PDF page size (the image keeps all its pixels). */
const MUMMY_PAGE_WIDTH_PT = 5 * 72;

// typescripts: Civil Aeronautics Board accident reports (US government works), 200 dpi
// black-and-white scans. Three pages of each report, a quarter, half and three quarters of the way
// through its plain-text pages (no tables, pictures or contents); the first four from four reports.
const TYPESCRIPT_PAGES: [file: string, page: number, revid: number][] = [
  ['CAB Accident Report, TWA Flight 6.pdf', 9, 6531091],
  ['CAB Accident Report, Northeast Airlines Flight 801.pdf', 4, 6811979],
  ['CAB Accident Report, American Airlines Flight 20.pdf', 9, 7523588],
  ['CAB Accident Report, Frontier Airlines Flight 32.pdf', 3, 15724209],
  ['CAB Accident Report, Pan American Flight 161.pdf', 4, 15997369],
  ['Aviation Accident Report, Western Air Lines Flight 1.pdf', 5, 8843296],
  ['CAB Accident Report, Eastern Air Lines Flight 21.pdf', 8, 7499112],
  ['CAB Accident Report, TWA Flight 6.pdf', 18, 6532789],
  ['CAB Accident Report, Northeast Airlines Flight 801.pdf', 8, 6811983],
  ['CAB Accident Report, American Airlines Flight 20.pdf', 17, 7526521],
  ['CAB Accident Report, Frontier Airlines Flight 32.pdf', 5, 15724228],
  ['CAB Accident Report, Pan American Flight 161.pdf', 7, 15997380],
  ['Aviation Accident Report, Western Air Lines Flight 1.pdf', 9, 8854023],
  ['CAB Accident Report, Eastern Air Lines Flight 21.pdf', 15, 7499836],
  ['CAB Accident Report, TWA Flight 6.pdf', 25, 6532816],
  ['CAB Accident Report, Northeast Airlines Flight 801.pdf', 13, 6399006],
  ['CAB Accident Report, American Airlines Flight 20.pdf', 24, 7529230],
  ['CAB Accident Report, Frontier Airlines Flight 32.pdf', 7, 15724248],
  ['CAB Accident Report, Pan American Flight 161.pdf', 10, 15997392],
  ['Aviation Accident Report, Western Air Lines Flight 1.pdf', 13, 8863932],
  ['CAB Accident Report, Eastern Air Lines Flight 21.pdf', 21, 7163156],
];

// letters: typed letters from the National Archives (Roosevelt papers), 300 dpi greyscale JPEGs. Every
// validated one-page JPEG of the set with at least 600 characters of text and nothing redacted, struck
// through or set as a table, in archive order; only those written by US federal officials (public
// domain as works of the US government). Letters by British diplomats in the set are left out: whether
// they are free to republish is not clear (Neville Butler's, 194807; Lord Lothian's draft, 194834).
const LETTER_DPI = 300;
const LETTER_PAGES: [file: string, revid: number][] = [
  ['Franklin D. Roosevelt to Winston Churchill - NARA - 194781.jpg', 7774126],
  ['Adolf Berle to Franklin D. Roosevelt - NARA - 194786.jpg', 7599998],
  ['Sumner Welles to Franklin D. Roosevelt - NARA - 194791.jpg', 8309614],
  ['Sumner Welles to Franklin D. Roosevelt - NARA - 194792.jpg', 8309615],
  ['Franklin D. Roosevelt to Winston Churchill - NARA - 194795.jpg', 15391392],
  ['Franklin D. Roosevelt to Mackenzie King - NARA - 194796.jpg', 7774119],
  ['Sumner Welles to Franklin D. Roosevelt - NARA - 194818.jpg', 8309618],
  ['Cordell Hull to Franklin D. Roosevelt - NARA - 194830.jpg', 7702002],
  [
    'Extemporaneous remarks from rear platform of special train at Garrett, Indiana. - NARA - 197586.jpg',
    7756689,
  ],
];

const pdfs = new Map<string, Promise<PDFDocument>>();
const sourcePdf = (file: string) => {
  if (!pdfs.has(file))
    pdfs.set(
      file,
      fetchBytes(commonsUrl(file)).then((b) => PDFDocument.load(b)),
    );
  return pdfs.get(file) as Promise<PDFDocument>;
};

const CATEGORIES: Record<string, RealCategory> = {
  'historical-1827': {
    description: 'Real 1827 book scan (Wikisource-validated transcription)',
    source: `${MUMMY} on Wikimedia Commons; transcription by English Wikisource contributors`,
    pages: () =>
      MUMMY_PAGES.map(([n, revid]) => ({
        title: `Page:${MUMMY}/${n}`,
        revid,
        async add(doc) {
          const fileUrl = encodeURIComponent(underscored(MUMMY));
          const jpg = await fetchBytes(
            `https://upload.wikimedia.org/wikipedia/commons/thumb/${MUMMY_HASH_PATH}/${fileUrl}/page${n}-${MUMMY_IMAGE_WIDTH}px-${fileUrl}.jpg`,
          );
          const image = await doc.embedJpg(jpg);
          const height = (MUMMY_PAGE_WIDTH_PT * image.height) / image.width;
          doc
            .addPage([MUMMY_PAGE_WIDTH_PT, height])
            .drawImage(image, { x: 0, y: 0, width: MUMMY_PAGE_WIDTH_PT, height });
        },
      })),
  },
  typescripts: {
    description: 'Real typewritten reports, 200 dpi black-and-white scans (Wikisource-validated)',
    source:
      'Civil Aeronautics Board accident reports (US government, public domain) on ' +
      'Wikimedia Commons; transcription by English Wikisource contributors',
    pages: () =>
      TYPESCRIPT_PAGES.map(([file, n, revid]) => ({
        title: `Page:${file}/${n}`,
        revid,
        // The page as the archive published it: its own scan, untouched.
        async add(doc) {
          const [page] = await doc.copyPages(await sourcePdf(file), [n - 1]);
          doc.addPage(page);
        },
      })),
  },
  letters: {
    description: 'Real typed letters, 300 dpi greyscale archive scans (Wikisource-validated)',
    source:
      'Letters by US federal officials from the Roosevelt papers (US National Archives, public domain) ' +
      'on Wikimedia Commons; transcription by English Wikisource contributors',
    pages: () =>
      LETTER_PAGES.map(([file, revid]) => ({
        title: `Page:${file}`,
        revid,
        async add(doc) {
          const image = await doc.embedJpg(await fetchBytes(commonsUrl(file)));
          const [width, height] = [(image.width / LETTER_DPI) * 72, (image.height / LETTER_DPI) * 72];
          doc.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
        },
      })),
  },
};

async function build(id: string, category: RealCategory, version: number) {
  const full = await PDFDocument.create();
  const quick = await PDFDocument.create();
  for (const doc of [full, quick]) {
    doc.setProducer(`ClearScan benchmark corpus v${version}`);
    doc.setCreator('tools/bench/wikisource.ts');
    doc.setCreationDate(FIXED_DATE);
    doc.setModificationDate(FIXED_DATE);
  }
  const truth: string[] = [];
  const sources: string[] = [];
  for (const [i, page] of category.pages().entries()) {
    const raw = new TextDecoder().decode(
      await fetchBytes(`https://en.wikisource.org/w/index.php?oldid=${page.revid}&action=raw`),
    );
    const { truth: pageTruth, quality } = wikitextToTruth(raw);
    if (quality !== 4) throw new Error(`${page.title} is not validated (quality ${quality})`);
    for (const doc of i < PR_PAGES ? [full, quick] : [full]) await page.add(doc);
    truth.push(pageTruth);
    const link = `https://en.wikisource.org/wiki/${encodeURIComponent(underscored(page.title))}`;
    sources.push(`${link}?oldid=${page.revid}`);
    console.log(`${page.title}: ${pageTruth.length} chars, validated`);
  }
  const pdf = Buffer.from(await full.save());
  const prPdf = Buffer.from(await quick.save());
  writeFileSync(join(corpusDir, `${id}.pdf`), pdf);
  writeFileSync(join(corpusDir, `${id}.pr.pdf`), prPdf);
  writeFileSync(
    join(truthDir, `${id}.json`),
    `${JSON.stringify({ category: id, pages: truth, sources }, null, 2)}\n`,
  );
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  console.log(`${id}: ${truth.length} pages, ${(pdf.length / 1e6).toFixed(1)} MB`);
  return {
    id,
    description: category.description,
    source: category.source,
    file: `${id}.pdf`,
    bytes: pdf.length,
    sha256: sha(pdf),
    prFile: `${id}.pr.pdf`,
    prBytes: prPdf.length,
    prSha256: sha(prPdf),
  };
}

async function main() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const ids = process.argv.slice(2);
  for (const id of ids) if (!CATEGORIES[id]) throw new Error(`unknown category ${id}`);
  for (const [id, category] of Object.entries(CATEGORIES)) {
    if (ids.length && !ids.includes(id)) continue;
    const entry = await build(id, category, manifest.version);
    const at = manifest.categories.findIndex((c: { id: string }) => c.id === id);
    if (at >= 0) manifest.categories[at] = entry;
    else manifest.categories.push(entry);
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

await main();
