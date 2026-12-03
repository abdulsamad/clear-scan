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

async function textLayer(pdf: Uint8Array): Promise<string[]> {
  const task = await openWithPdfjs(pdf.slice());
  const doc = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    pages.push(
      content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')).join(''),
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

/** The exact image the pipeline OCRs for a page, as PNG (for the native-Tesseract reference). */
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
