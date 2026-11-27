// Generates the synthetic benchmark corpus (dev server only). Driven by tools/bench/generate.bench.ts.
// Every page is rendered with bundled fonts and a seeded PRNG, so the corpus is fully reproducible
// in the same browser build; it is generated once and its SHA-256s are committed.

import {
  beginText,
  degrees,
  endText,
  moveText,
  PDFDocument,
  type PDFFont,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  StandardFonts,
  setFontAndSize,
  setTextRenderingMode,
  showText,
  TextRenderingMode,
} from 'pdf-lib';
import sansUrl from '../../../tools/bench/fonts/NotoSans-Regular.ttf?url';
import serifUrl from '../../../tools/bench/fonts/NotoSerif-Regular.ttf?url';
import eng from '../../../tools/bench/text/paragraphs.json';
import deu from '../../../tools/bench/text/paragraphs.deu.json';
import fra from '../../../tools/bench/text/paragraphs.fra.json';
import por from '../../../tools/bench/text/paragraphs.por.json';
import spa from '../../../tools/bench/text/paragraphs.spa.json';
import { CATEGORIES, type Category, CORPUS_VERSION, PAGES_PER_CATEGORY } from './categories';

const TEXT: Record<string, readonly string[]> = {
  eng: eng.paragraphs,
  fra: fra.paragraphs,
  deu: deu.paragraphs,
  spa: spa.paragraphs,
  por: por.paragraphs,
};

const PAGE_PT = { width: 612, height: 792 };
const MARGIN_PT = 72;
const COLUMN_GAP_PT = 28;
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let fontsReady: Promise<void> | undefined;
function loadFonts(): Promise<void> {
  fontsReady ??= (async () => {
    for (const [family, url] of [
      ['BenchSerif', serifUrl],
      ['BenchSans', sansUrl],
    ] as const) {
      const face = new FontFace(family, `url(${url})`);
      document.fonts.add(await face.load());
    }
  })();
  return fontsReady;
}

interface Line {
  text: string;
  /** Baseline position in points from the page's top-left corner. */
  x: number;
  y: number;
}

/** Fill the text area with whole paragraphs (cut at the bottom), one or two columns. */
function layout(ctx: CanvasRenderingContext2D, category: Category, family: string, firstParagraph: number) {
  const paragraphs = TEXT[category.language];
  if (!paragraphs) throw new Error(`no text for language ${category.language}`);
  const lineHeight = category.fontPt * 1.35;
  const columnWidth =
    (PAGE_PT.width - 2 * MARGIN_PT - (category.columns - 1) * COLUMN_GAP_PT) / category.columns;
  ctx.font = `${category.fontPt}px ${family}`; // measure in points (1px = 1pt here)
  const lines: Line[] = [];
  let column = 0;
  let y = MARGIN_PT + category.fontPt;
  let p = firstParagraph;
  const bottom = PAGE_PT.height - MARGIN_PT;
  outer: while (true) {
    const words = (paragraphs[p % paragraphs.length] as string).split(' ');
    p++;
    let current = '';
    const flush = () => {
      const x = MARGIN_PT + column * (columnWidth + COLUMN_GAP_PT);
      lines.push({ text: current, x, y });
      current = '';
      y += lineHeight;
      if (y > bottom) {
        if (++column >= category.columns) return false;
        y = MARGIN_PT + category.fontPt;
      }
      return true;
    };
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && ctx.measureText(candidate).width > columnWidth) {
        if (!flush()) break outer;
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current && !flush()) break;
    y += lineHeight * 0.5; // paragraph gap
    if (y > bottom) {
      if (++column >= category.columns) break;
      y = MARGIN_PT + category.fontPt;
    }
  }
  return { lines, truth: lines.map((l) => l.text).join('\n') };
}

function renderImage(category: Category, lines: Line[], family: string, random: () => number) {
  const scale = category.dpi / 72;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PAGE_PT.width * scale);
  canvas.height = Math.round(PAGE_PT.height * scale);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const skew = category.skew ? (random() * 2 - 1) * category.skew : 0;
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((skew * Math.PI) / 180);
  ctx.translate(-canvas.width / 2, -canvas.height / 2);
  ctx.fillStyle = '#141414';
  ctx.font = `${category.fontPt * scale}px ${family}`;
  for (const line of lines) ctx.fillText(line.text, line.x * scale, line.y * scale);
  ctx.restore();

  let out = canvas;
  if (category.blur) {
    out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const octx = out.getContext('2d') as CanvasRenderingContext2D;
    octx.filter = `blur(${category.blur}px)`;
    octx.drawImage(canvas, 0, 0);
  }
  if (category.noise) {
    const octx = out.getContext('2d') as CanvasRenderingContext2D;
    const image = octx.getImageData(0, 0, out.width, out.height);
    for (let i = 0; i < image.data.length; i += 4) {
      if (random() < category.noise) {
        const v = random() < 0.5 ? 0 : 255;
        image.data[i] = v;
        image.data[i + 1] = v;
        image.data[i + 2] = v;
      }
    }
    octx.putImageData(image, 0, 0);
  }
  return { canvas: out, skew };
}

const encode = (canvas: HTMLCanvasElement, encoding: Category['encoding']) =>
  new Promise<Uint8Array>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)))
          : reject(new Error('encode failed')),
      encoding === 'png' ? 'image/png' : 'image/jpeg',
      encoding === 'png' ? undefined : encoding,
    ),
  );

/** A bad OCR layer like real scans carry: the right lines with ~15% of letters wrong, invisible. */
function addBadTextLayer(page: PDFPage, font: PDFFont, lines: Line[], fontPt: number, random: () => number) {
  const key = page.node.newFontDictionary(font.name, font.ref);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (const line of lines) {
    const corrupted = Array.from(line.text, (c) =>
      /[a-z]/i.test(c) && random() < 0.15 ? letters[Math.floor(random() * 26)] : c,
    ).join('');
    page.pushOperators(
      pushGraphicsState(),
      beginText(),
      setFontAndSize(key, fontPt),
      setTextRenderingMode(TextRenderingMode.Invisible),
      moveText(line.x, PAGE_PT.height - line.y),
      showText(font.encodeText(corrupted)),
      endText(),
      popGraphicsState(),
    );
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function generate(categoryId: string) {
  await loadFonts();
  const categoryIndex = CATEGORIES.findIndex((c) => c.id === categoryId);
  const category = CATEGORIES[categoryIndex];
  if (!category) throw new Error(`unknown category ${categoryId}`);
  const measure = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;

  const doc = await PDFDocument.create();
  doc.setProducer(`ClearScan benchmark corpus v${CORPUS_VERSION}`);
  doc.setCreator('tools/bench/generate.bench.ts');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);

  const truth: string[] = [];
  const meta: { skew: number; rotate: number }[] = [];
  for (let i = 0; i < (category.pages ?? PAGES_PER_CATEGORY); i++) {
    const random = rng((categoryIndex + 1) * 100_003 + i * 7919);
    const family = i % 2 === 0 ? 'BenchSerif' : 'BenchSans';
    const firstParagraph = (categoryIndex * 97 + i * 13) % (TEXT[category.language]?.length ?? 1);
    const { lines, truth: pageTruth } = layout(measure, category, family, firstParagraph);
    const { canvas, skew } = renderImage(category, lines, family, random);
    const bytes = await encode(canvas, category.encoding);
    const image = category.encoding === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

    const rotate: 0 | 90 | 180 | 270 = category.rotate ? (([90, 180, 270] as const)[i % 3] ?? 90) : 0;
    const quarter = rotate % 180 !== 0;
    const page = doc.addPage(quarter ? [PAGE_PT.height, PAGE_PT.width] : [PAGE_PT.width, PAGE_PT.height]);
    page.setRotation(degrees(rotate));
    const W = page.getWidth();
    const H = page.getHeight();
    const origin = ({ 0: [0, 0], 90: [W, 0], 180: [W, H], 270: [0, H] } as const)[rotate];
    page.drawImage(image, { x: origin[0], y: origin[1], ...PAGE_PT, rotate: degrees(rotate) });
    if (!rotate) addBadTextLayer(page, helvetica, lines, category.fontPt, random);

    truth.push(pageTruth);
    meta.push({ skew: Math.round(skew * 100) / 100, rotate });
  }
  const pdf = await doc.save();
  return { id: category.id, pdfBase64: toBase64(pdf), truth, meta };
}

window.bench = { generate };

declare global {
  interface Window {
    bench: Record<string, (...args: never[]) => Promise<unknown>>;
  }
}
