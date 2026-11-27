import type { CanvasFactory, OcrAssets } from '@clearscan/core';

declare const __LIBS__: {
  tesseract: string;
  tesseractCore: string;
  pdfjs: string;
  tessdata: string;
  /** Byte size of each engine file, by public path (for download progress). */
  sizes: Record<string, number>;
};

const absolute = (path: string) => new URL(path, location.href).href;

/** Versioned runtime files copied into /lib/ by the build (see vite/libs.ts). */
export const assets: OcrAssets = {
  tesseract: {
    workerUrl: absolute(`${__LIBS__.tesseract}worker.min.js`),
    coreUrl: absolute(__LIBS__.tesseractCore),
  },
  pdfjsWorkerUrl: absolute(`${__LIBS__.pdfjs}pdf.worker.min.mjs`),
  pdfjsDataUrl: absolute(__LIBS__.pdfjs),
  modelsUrl: absolute(__LIBS__.tessdata),
  sizes: Object.fromEntries(Object.entries(__LIBS__.sizes).map(([path, size]) => [absolute(path), size])),
};

export const createCanvas: CanvasFactory = (width, height) =>
  Object.assign(document.createElement('canvas'), { width, height });
