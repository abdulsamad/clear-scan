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
import naskhUrl from '../../../tools/bench/fonts/NotoNaskhArabic-Regular.ttf?url';
import nastaliqUrl from '../../../tools/bench/fonts/NotoNastaliqUrdu-Regular.ttf?url';
import arabicSansUrl from '../../../tools/bench/fonts/NotoSansArabic-Regular.ttf?url';
import devanagariSansUrl from '../../../tools/bench/fonts/NotoSansDevanagari-Regular.ttf?url';
import timesBoldUrl from '../../../tools/bench/fonts/LiberationSerif-Bold.ttf?url';
import timesUrl from '../../../tools/bench/fonts/LiberationSerif-Regular.ttf?url';
import sansUrl from '../../../tools/bench/fonts/NotoSans-Regular.ttf?url';
import chineseSansUrl from '../../../tools/bench/fonts/NotoSansSC-Regular.subset.ttf?url';
import devanagariSerifUrl from '../../../tools/bench/fonts/NotoSerifDevanagari-Regular.ttf?url';
import serifUrl from '../../../tools/bench/fonts/NotoSerif-Regular.ttf?url';
import chineseSerifUrl from '../../../tools/bench/fonts/NotoSerifSC-Regular.subset.ttf?url';
import ara from '../../../tools/bench/text/paragraphs.ara.json';
import chiSim from '../../../tools/bench/text/paragraphs.chi_sim.json';
import eng from '../../../tools/bench/text/paragraphs.json';
import deu from '../../../tools/bench/text/paragraphs.deu.json';
import fra from '../../../tools/bench/text/paragraphs.fra.json';
import hin from '../../../tools/bench/text/paragraphs.hin.json';
import por from '../../../tools/bench/text/paragraphs.por.json';
import spa from '../../../tools/bench/text/paragraphs.spa.json';
import urd from '../../../tools/bench/text/paragraphs.urd.json';
import { CATEGORIES, type Category, CORPUS_VERSION, PAGES_PER_CATEGORY } from './categories';
import { registerEntry } from './register';

const TEXT: Record<string, readonly string[]> = {
  eng: eng.paragraphs,
  fra: fra.paragraphs,
  deu: deu.paragraphs,
  spa: spa.paragraphs,
  por: por.paragraphs,
  hin: hin.paragraphs,
  urd: urd.paragraphs,
  ara: ara.paragraphs,
  chi_sim: chiSim.paragraphs,
};

const FONTS = {
  BenchSerif: serifUrl,
  BenchSans: sansUrl,
  BenchDevanagariSerif: devanagariSerifUrl,
  BenchDevanagariSans: devanagariSansUrl,
  BenchNastaliq: nastaliqUrl,
  BenchNaskh: naskhUrl,
  BenchArabicSans: arabicSansUrl,
  BenchChineseSerif: chineseSerifUrl,
  BenchChineseSans: chineseSansUrl,
  BenchTimes: timesUrl,
};

/** How a language's text is set (ADR 51). */
interface Setting {
  /** Typefaces of even and odd pages. */
  fonts: readonly [keyof typeof FONTS, keyof typeof FONTS];
  /** Baseline to baseline, in ems. */
  lineHeight: number;
  rtl?: true;
  /** Lines may break between any two characters (Chinese), not only at spaces. */
  breakAnywhere?: true;
  /** The old text layer is Latin junk, as an English-only OCR leaves on a page in another script. */
  latinJunk?: true;
}
const LATIN: Setting = { fonts: ['BenchSerif', 'BenchSans'], lineHeight: 1.35 };
const REGISTER: Setting = { fonts: ['BenchTimes', 'BenchTimes'], lineHeight: 1.15 };
const SETTINGS: Record<string, Setting> = {
  hin: { fonts: ['BenchDevanagariSerif', 'BenchDevanagariSans'], lineHeight: 1.6, latinJunk: true },
  urd: { fonts: ['BenchNastaliq', 'BenchNastaliq'], lineHeight: 2.2, rtl: true, latinJunk: true },
  ara: { fonts: ['BenchNaskh', 'BenchArabicSans'], lineHeight: 1.8, rtl: true, latinJunk: true },
  chi_sim: {
    fonts: ['BenchChineseSerif', 'BenchChineseSans'],
    lineHeight: 1.5,
    breakAnywhere: true,
    latinJunk: true,
  },
};
const settingOf = (category: Category) =>
  category.register ? REGISTER : (SETTINGS[category.language] ?? LATIN);

/**
 * Chinese text as the pieces a line can break between: one character or a run of Latin letters and
 * digits, with closing punctuation kept on the line before and opening punctuation on the line after.
 */
const breakable = (text: string) =>
  text.match(/[（『「《〈‘“(]*(?:[A-Za-z0-9]+|.)[，。、；：？！）』」》〉…—’”),.;:?!]*/gsu) ?? [];

const PAGE_PT = { width: 612, height: 792 };
const MARGIN_PT = 72;
const COLUMN_GAP_PT = 28;
/** A register is set closer to the edge of the sheet than a book. */
const REGISTER_MARGIN_PT = 54;
const LOGO_PT = 40;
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
    for (const [family, url] of Object.entries(FONTS)) {
      const face = new FontFace(family, `url(${url})`);
      document.fonts.add(await face.load());
    }
    // Only the register pages print in bold.
    document.fonts.add(await new FontFace('BenchTimes', `url(${timesBoldUrl})`, { weight: '700' }).load());
  })();
  return fontsReady;
}

interface Line {
  text: string;
  /** Baseline position in points from the page's top-left corner: the column's left end. */
  x: number;
  y: number;
  /** The column's width in points (a right-to-left line is drawn from its right end). */
  width: number;
  /** This many characters at the start are bold (a register entry's label). */
  bold?: number;
  /** A picture of LOGO_PT a side, its top left at (x, y), instead of text. */
  logo?: true;
}

/** Draw a line, or only measure it (without `at`), its first `bold` characters in bold. */
function setLine(
  ctx: CanvasRenderingContext2D,
  font: string,
  text: string,
  bold: number,
  at?: { x: number; y: number },
): number {
  ctx.font = `bold ${font}`;
  const label = text.slice(0, bold);
  const labelWidth = ctx.measureText(label).width;
  if (at) ctx.fillText(label, at.x, at.y);
  ctx.font = font;
  const rest = text.slice(bold);
  if (at) ctx.fillText(rest, at.x + labelWidth, at.y);
  return labelWidth + ctx.measureText(rest).width;
}

/** Fill the text area with register entries, a blank line between them, one or two columns. */
function layoutRegister(
  ctx: CanvasRenderingContext2D,
  category: Category,
  family: string,
  random: () => number,
) {
  const font = `${category.fontPt}px ${family}`;
  const lineHeight = category.fontPt * REGISTER.lineHeight;
  const bottom = PAGE_PT.height - REGISTER_MARGIN_PT;
  const columnWidth =
    (PAGE_PT.width - 2 * REGISTER_MARGIN_PT - (category.columns - 1) * COLUMN_GAP_PT) / category.columns;
  const lines: Line[] = [];
  for (let column = 0; column < category.columns; column++) {
    const x = REGISTER_MARGIN_PT + column * (columnWidth + COLUMN_GAP_PT);
    let y = REGISTER_MARGIN_PT + category.fontPt;
    while (y <= bottom) {
      for (const { label, text, logo } of registerEntry(random)) {
        if (logo) {
          if (y + LOGO_PT <= bottom)
            lines.push({ text: '', x, y: y - lineHeight * 0.6, width: LOGO_PT, logo });
          y += LOGO_PT + lineHeight * 0.6;
          continue;
        }
        let bold = label.length;
        let current = label;
        const flush = () => {
          if (y <= bottom) lines.push({ text: current, x, y, width: columnWidth, bold });
          y += lineHeight;
          bold = 0;
        };
        for (const word of text.split(' ').filter(Boolean)) {
          const candidate = `${current} ${word}`;
          if (setLine(ctx, font, candidate, bold) > columnWidth) {
            flush();
            current = word;
          } else {
            current = candidate;
          }
        }
        flush();
      }
      y += lineHeight;
    }
  }
  return {
    lines,
    truth: lines
      .filter((l) => !l.logo)
      .map((l) => l.text)
      .join('\n'),
  };
}

/** A round emblem: a coloured ring, a dark middle and light strokes across it. No words to read. */
function drawLogo(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, random: () => number) {
  const [cx, cy, r] = [x + size / 2, y + size / 2, size / 2];
  const disc = (radius: number, colour: string) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
    ctx.fill();
  };
  ctx.save();
  disc(r, '#d8502f');
  disc(r * 0.75, '#fff');
  disc(r * 0.68, '#3b3a36');
  ctx.strokeStyle = '#c9c2b4';
  ctx.lineWidth = size * 0.05;
  for (let stroke = 0; stroke < 6; stroke++) {
    const [from, to] = [random() * 2 * Math.PI, random() * 2 * Math.PI];
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.6 * Math.cos(from), cy + r * 0.6 * Math.sin(from));
    ctx.lineTo(cx + r * 0.6 * Math.cos(to), cy + r * 0.6 * Math.sin(to));
    ctx.stroke();
  }
  ctx.restore();
}

/** Fill the text area with whole paragraphs (cut at the bottom), one or two columns. */
function layout(ctx: CanvasRenderingContext2D, category: Category, family: string, firstParagraph: number) {
  const paragraphs = TEXT[category.language];
  if (!paragraphs) throw new Error(`no text for language ${category.language}`);
  const setting = settingOf(category);
  const lineHeight = category.fontPt * setting.lineHeight;
  const columnWidth =
    (PAGE_PT.width - 2 * MARGIN_PT - (category.columns - 1) * COLUMN_GAP_PT) / category.columns;
  ctx.font = `${category.fontPt}px ${family}`; // measure in points (1px = 1pt here)
  const lines: Line[] = [];
  let column = 0;
  let y = MARGIN_PT + category.fontPt;
  let p = firstParagraph;
  const bottom = PAGE_PT.height - MARGIN_PT;
  const space = setting.breakAnywhere ? '' : ' ';
  outer: while (true) {
    const paragraph = paragraphs[p % paragraphs.length] as string;
    const all = setting.breakAnywhere ? breakable(paragraph) : paragraph.split(' ');
    // A short page has only the first words of its first paragraph.
    const words = category.words ? all.slice(0, category.words) : all;
    p++;
    let current = '';
    const flush = () => {
      const x = MARGIN_PT + column * (columnWidth + COLUMN_GAP_PT);
      lines.push({ text: current, x, y, width: columnWidth });
      current = '';
      y += lineHeight;
      if (y > bottom) {
        if (++column >= category.columns) return false;
        y = MARGIN_PT + category.fontPt;
      }
      return true;
    };
    for (const word of words) {
      const candidate = current ? `${current}${space}${word}` : word;
      if (current && ctx.measureText(candidate).width > columnWidth) {
        if (!flush()) break outer;
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current && !flush()) break;
    if (category.words) break;
    y += lineHeight * 0.5; // paragraph gap
    if (y > bottom) {
      if (++column >= category.columns) break;
      y = MARGIN_PT + category.fontPt;
    }
  }
  return { lines, truth: lines.map((l) => l.text).join('\n') };
}

function renderImage(
  category: Category,
  lines: Line[],
  family: string,
  random: () => number,
  smeared: boolean,
) {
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
  const { ink } = category;
  ctx.fillStyle = ink === undefined ? '#141414' : `rgb(${ink},${ink},${ink})`;
  ctx.font = `${category.fontPt * scale}px ${family}`;
  const { rtl } = settingOf(category);
  if (rtl) {
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
  }
  for (const line of lines) {
    if (line.logo) drawLogo(ctx, line.x * scale, line.y * scale, LOGO_PT * scale, random);
    else if (line.bold === undefined)
      ctx.fillText(line.text, (rtl ? line.x + line.width : line.x) * scale, line.y * scale);
    else
      setLine(ctx, `${category.fontPt * scale}px ${family}`, line.text, line.bold, {
        x: line.x * scale,
        y: line.y * scale,
      });
  }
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
  if (smeared) smear(out, scale, random);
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
  if (category.photo) lightLikeAPhoto(out, random);
  if (category.bitonal) blackAndWhite(out);
  return { canvas: out, skew };
}

/**
 * Double the left of a page sideways, as when the sheet moves under the scanner: each row is mixed
 * with itself shifted by up to 5 pixels at the left edge and none from the middle on, more in some
 * bands of rows than others. Then punch three ragged holes in the margin.
 */
function smear(canvas: HTMLCanvasElement, scale: number, random: () => number) {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const { width: w, height: h } = canvas;
  const source = ctx.getImageData(0, 0, w, h);
  const image = ctx.createImageData(source);
  image.data.set(source.data);
  const reach = (0.45 + 0.15 * random()) * w;
  const [phase, period] = [random() * 2 * Math.PI, (0.15 + 0.15 * random()) * h];
  for (let y = 0; y < h; y++) {
    const strength = 3.5 + Math.sin(phase + (2 * Math.PI * y) / period);
    for (let x = 0; x < reach; x++) {
      const shift = Math.round(strength * (1 - x / reach));
      const [i, j] = [(y * w + x) * 4, (y * w + Math.min(w - 1, x + shift)) * 4];
      for (let c = 0; c < 3; c++)
        image.data[i + c] = ((source.data[i + c] ?? 0) + (source.data[j + c] ?? 0)) / 2;
    }
  }
  ctx.putImageData(image, 0, 0);
  // The far corner lifts off the glass and scans grey.
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  const lifted = ctx.createRadialGradient(w, 0, 0, w, 0, 0.45 * w);
  lifted.addColorStop(0, 'rgb(190,196,206)');
  lifted.addColorStop(1, 'rgb(255,255,255)');
  ctx.fillStyle = lifted;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
  ctx.fillStyle = '#3a3a3a';
  for (const down of [0.15, 0.5, 0.9]) {
    ctx.beginPath();
    for (let step = 0; step < 24; step++) {
      const angle = (step / 24) * 2 * Math.PI;
      const radius = (6 + 2 * random()) * scale;
      ctx.lineTo(24 * scale + radius * Math.cos(angle), down * h + radius * Math.sin(angle));
    }
    ctx.fill();
  }
}

/** Every pixel black or white, split at mid-grey, as a scanner's 1-bit mode does. */
function blackAndWhite(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = ((d[i] ?? 0) + 2 * (d[i + 1] ?? 0) + (d[i + 2] ?? 0)) / 4 < 128 ? 0 : 255;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
  }
  ctx.putImageData(image, 0, 0);
}

/**
 * Light a page as a phone photo of it is lit: brightness falling off across the page from a random
 * side, a soft shadow (a hand, the phone) over one corner, warm indoor light, and sensor grain. The
 * darkest paper ends up about a third as bright as the lightest, still easy for a person to read.
 */
function lightLikeAPhoto(canvas: HTMLCanvasElement, random: () => number) {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const { width: w, height: h } = canvas;
  const grey = (v: number) => `rgb(${v},${v},${v})`;
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  const angle = random() * 2 * Math.PI;
  const [dx, dy] = [(Math.cos(angle) * w) / 2, (Math.sin(angle) * h) / 2];
  const falloff = ctx.createLinearGradient(w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy);
  falloff.addColorStop(0, grey(255));
  falloff.addColorStop(1, grey(Math.round(150 + 40 * random())));
  ctx.fillStyle = falloff;
  ctx.fillRect(0, 0, w, h);
  const [cx, cy] = [random() < 0.5 ? 0 : w, random() < 0.5 ? 0 : h];
  const radius = (0.35 + 0.2 * random()) * Math.hypot(w, h);
  const shadow = ctx.createRadialGradient(cx, cy, radius * 0.5, cx, cy, radius);
  shadow.addColorStop(0, grey(Math.round(140 + 30 * random())));
  shadow.addColorStop(1, grey(255));
  ctx.fillStyle = shadow;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgb(255,242,222)';
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
  const image = ctx.getImageData(0, 0, w, h);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (random() + random() + random() - 1.5) * 16; // about normal, sd 8
    image.data[i] = (image.data[i] ?? 0) + grain;
    image.data[i + 1] = (image.data[i + 1] ?? 0) + grain;
    image.data[i + 2] = (image.data[i + 2] ?? 0) + grain;
  }
  ctx.putImageData(image, 0, 0);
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

/**
 * A bad OCR layer like real scans carry, invisible: the right lines with ~15% of letters wrong, or for
 * another script (`latinJunk`), a random Latin letter for every character, as English-only OCR leaves.
 */
function addBadTextLayer(
  page: PDFPage,
  font: PDFFont,
  lines: Line[],
  fontPt: number,
  random: () => number,
  latinJunk = false,
) {
  const key = page.node.newFontDictionary(font.name, font.ref);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (const line of lines) {
    const corrupted = Array.from(line.text, (c) =>
      latinJunk
        ? /\s/.test(c)
          ? c
          : letters[Math.floor(random() * 26)]
        : /[a-z]/i.test(c) && random() < 0.15
          ? letters[Math.floor(random() * 26)]
          : c,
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
  const meta: { skew: number; rotate: number; turned?: number }[] = [];
  for (let i = 0; i < (category.pages ?? PAGES_PER_CATEGORY); i++) {
    const random = rng((categoryIndex + 1) * 100_003 + i * 7919);
    const setting = settingOf(category);
    const family = setting.fonts[i % 2] as string;
    const firstParagraph = (categoryIndex * 97 + i * 13) % (TEXT[category.language]?.length ?? 1);
    const { lines, truth: pageTruth } = category.register
      ? layoutRegister(measure, category, family, random)
      : layout(measure, category, family, firstParagraph);
    const smeared = Boolean(category.smeared) && i % 2 === 1;
    const { canvas, skew } = renderImage(category, lines, family, random, smeared);
    const bytes = await encode(canvas, category.encoding);
    const image = category.encoding === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

    // The image is drawn turned counter-clockwise. A /Rotate page says so and displays upright; a page
    // scanned sideways or upside down (`turned`) does not, and displays as it was fed.
    const rotate: 0 | 90 | 180 | 270 =
      category.rotate || category.turned ? (([90, 180, 270] as const)[i % 3] ?? 90) : 0;
    const quarter = rotate % 180 !== 0;
    const page = doc.addPage(quarter ? [PAGE_PT.height, PAGE_PT.width] : [PAGE_PT.width, PAGE_PT.height]);
    page.setRotation(degrees(category.turned ? 0 : rotate));
    const W = page.getWidth();
    const H = page.getHeight();
    const origin = ({ 0: [0, 0], 90: [W, 0], 180: [W, H], 270: [0, H] } as const)[rotate];
    page.drawImage(image, { x: origin[0], y: origin[1], ...PAGE_PT, rotate: degrees(rotate) });
    if (!rotate) addBadTextLayer(page, helvetica, lines, category.fontPt, random, setting.latinJunk);

    truth.push(pageTruth);
    meta.push({
      skew: Math.round(skew * 100) / 100,
      rotate: category.turned ? 0 : rotate,
      ...(category.turned ? { turned: rotate } : {}),
    });
  }
  const pdf = await doc.save();
  return { id: category.id, pdfBase64: toBase64(pdf), truth, meta };
}

/**
 * A category's whole text, once in each of its typefaces, as elements the browser lays out (off
 * screen), so `generate.bench.ts` can ask it which fonts drew them: a character missing from a font
 * would be drawn in a system font, which differs between machines. Returns the elements' ids.
 */
async function textForFontCheck(categoryId: string) {
  await loadFonts();
  const category = CATEGORIES.find((c) => c.id === categoryId);
  if (!category) throw new Error(`unknown category ${categoryId}`);
  document.getElementById('font-check')?.remove();
  const container = document.createElement('div');
  container.id = 'font-check';
  container.style.cssText = 'position: absolute; left: -100000px; width: 600px';
  const ids = [...new Set(settingOf(category).fonts)].map((family) => {
    const element = document.createElement('div');
    element.id = `font-check-${family}`;
    element.style.fontFamily = family;
    element.textContent = (TEXT[category.language] ?? []).join('\n');
    container.append(element);
    return element.id;
  });
  document.body.append(container);
  // Chrome reports the fonts of laid-out text only: lay it out now and let a frame pass.
  container.getBoundingClientRect();
  await new Promise(requestAnimationFrame);
  return ids;
}

window.bench = { generate, textForFontCheck };

declare global {
  interface Window {
    bench: Record<string, (...args: never[]) => Promise<unknown>>;
  }
}
