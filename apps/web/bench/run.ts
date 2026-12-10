// Benchmark runner harness (dev server only). Driven by tools/bench/run.bench.ts.
// Runs the real pipeline on one corpus PDF and returns, per page, Tesseract's text and the text
// a PDF viewer would copy out of the output file.

import * as pdfjs from 'pdfjs-dist';
import { ocrPdf } from '../../../packages/core/src/pipeline';
import { analysePage } from '../../../packages/core/src/classify';
import { readingDpi, renderPage } from '../../../packages/core/src/render';
import { assets, createCanvas } from '../src/assets';

// Pin one Tesseract build: relaxed-SIMD results can depend on the CPU, plain SIMD does not.
const benchAssets = {
  ...assets,
  tesseract: { ...assets.tesseract, coreUrl: `${assets.tesseract.coreUrl}tesseract-core-simd-lstm.wasm.js` },
};

function selectedFile(): File {
  const file = (document.getElementById('file') as HTMLInputElement).files?.[0];
  if (!file) throw new Error('no file selected');
  return file;
}

// pdf.js's image defaults (isOffscreenCanvasSupported), as the pipeline uses outside WebKit: the
// bench runs in Chromium, so reference renders match what the pipeline OCRs.
async function openWithPdfjs(bytes: Uint8Array) {
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
  return pdfjs.getDocument({
    data: bytes,
    wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
    iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    standardFontDataUrl: `${assets.pdfjsDataUrl}standard_fonts/`,
  });
}

/** Hebrew and Arabic-script letters, presentation forms included. */
const RIGHT_TO_LEFT = /[֐-ࣿיִ-﷿ﹰ-﻿]/u;

/** A line whose letters are mostly right-to-left ones. */
function readsRightToLeft(line: string): boolean {
  const letters = [...line].filter((c) => /\p{L}/u.test(c));
  return letters.filter((c) => RIGHT_TO_LEFT.test(c)).length * 2 > letters.length;
}

interface Placed {
  transform: number[];
  height: number;
}

/**
 * Whether a text item starts a new line after `previous`: its baseline is more than half a font size
 * away from the previous item's, measured across the previous item's direction of writing (ADR 30's
 * rule for a line). Consecutive words of a sloping line stay on one line however far it slopes.
 */
function startsLine(previous: Placed, item: Placed) {
  const [a = 1, b = 0, , , x0 = 0, y0 = 0] = previous.transform;
  const [, , , , x = 0, y = 0] = item.transform;
  const length = Math.hypot(a, b) || 1;
  const across = Math.abs(((x - x0) * -b + (y - y0) * a) / length);
  return across > previous.height / 2;
}

/**
 * The text a viewer copies out of each page, line by line. A page that reads mostly left to right is
 * taken as pdf.js lists it. On a right-to-left page pdf.js lists each line's words from left to right,
 * as for any right-to-left PDF (ADR 30), gives each word of a sloping line a line of its own, and puts a
 * vowel mark that starts a line at the end of the line above: there the lines are found from the
 * words' baselines, and a right-to-left one is taken from right to left, as PDFKit and a reader take
 * it. The score then measures the layer, not pdf.js.
 */
async function textLayer(pdf: Uint8Array): Promise<string[]> {
  const task = await openWithPdfjs(pdf.slice());
  const doc = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    const items = content.items.flatMap((item) => ('str' in item ? [item] : []));
    const lines: string[][] = [];
    if (readsRightToLeft(items.map((item) => item.str).join(''))) {
      let previous: Placed | undefined;
      for (const item of items) {
        if (!item.str.trim()) continue;
        if (!previous || startsLine(previous, item)) lines.push([]);
        lines.at(-1)?.push(item.str);
        previous = item;
      }
    } else {
      lines.push([]);
      for (const item of items) {
        lines.at(-1)?.push(item.str);
        if (item.hasEOL) lines.push([]);
      }
    }
    pages.push(
      lines.map((words) => (readsRightToLeft(words.join('')) ? words.reverse() : words).join(' ')).join('\n'),
    );
  }
  await task.destroy();
  return pages;
}

async function run(language = 'eng') {
  const bytes = new Uint8Array(await selectedFile().arrayBuffer());
  // resume off: every benchmark run measures fresh OCR, never results saved by an earlier run.
  const result = await ocrPdf(bytes, {
    assets: benchAssets,
    createCanvas,
    languages: [language],
    resume: false,
  });
  return {
    seconds: result.seconds,
    ocr: result.pages.map((p) => p.text),
    confidence: result.pages.map((p) => (p.confidence === null ? null : Math.round(p.confidence))),
    layer: await textLayer(result.pdf),
  };
}

/**
 * The image the pipeline renders for a page, as PNG, for the native-Tesseract reference: before the
 * pipeline cleans its own copy (ADR 52), so the reference reads the page as plain Tesseract would.
 */
async function renderForReference(pageNumber: number) {
  const task = await openWithPdfjs(new Uint8Array(await selectedFile().arrayBuffer()));
  const doc = await task.promise;
  // At the resolution the pipeline reads the page at (ADR 38).
  const { scanDpi } = await analysePage(await doc.getPage(pageNumber));
  const { image, dpi } = await renderPage(doc, pageNumber, createCanvas, readingDpi(scanDpi));
  await task.destroy();
  // PPM -> canvas -> PNG keeps the pixels identical while shrinking the transfer.
  const ppm = new Uint8Array(image);
  const header = new TextDecoder().decode(ppm.subarray(0, 40)).match(/^P6\n(\d+) (\d+)\n255\n/);
  if (!header) throw new Error('unexpected image format');
  const [width, height] = [Number(header[1]), Number(header[2])];
  const offset = header[0].length;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const rgba = ctx.createImageData(width, height);
  for (let s = offset, d = 0; d < rgba.data.length; s += 3, d += 4) {
    rgba.data[d] = ppm[s] ?? 0;
    rgba.data[d + 1] = ppm[s + 1] ?? 0;
    rgba.data[d + 2] = ppm[s + 2] ?? 0;
    rgba.data[d + 3] = 255;
  }
  ctx.putImageData(rgba, 0, 0);
  const png = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b as Blob), 'image/png'));
  const data = new Uint8Array(await png.arrayBuffer());
  let binary = '';
  for (let i = 0; i < data.length; i += 0x8000)
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return { pngBase64: btoa(binary), dpi };
}

window.bench = { run, renderForReference };
