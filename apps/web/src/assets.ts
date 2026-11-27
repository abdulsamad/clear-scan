import type { CanvasFactory, OcrAssets } from '@clearscan/core';

declare const __LIBS__: { tesseract: string; tesseractCore: string; pdfjs: string; tessdata: string };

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
};

export const createCanvas: CanvasFactory = (width, height) =>
  Object.assign(document.createElement('canvas'), { width, height });
