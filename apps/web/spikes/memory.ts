// Spike: peak memory of the assembly phase on a very large PDF, per browser engine.
// Recognises one real page to get a realistic Tesseract text layer, then grafts that layer onto
// every page (as assembly does) and saves - everything except running OCR on every page.

import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist';
import { assets, createCanvas } from '../src/assets';
import { recognize } from '../../../packages/core/src/engine/tesseract';
import { removeUnreachableObjects, shareIdenticalFonts } from '../../../packages/core/src/compact';
import { graftLayer } from '../../../packages/core/src/graft';
import { renderPage } from '../../../packages/core/src/render';
import { engine } from './shared';

const heapMb = () =>
  Math.round(((performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6);

window.spike = {
  async run() {
    const input = document.getElementById('file') as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) throw new Error('no file');
    const marks: Record<string, number> = {};
    const t0 = performance.now();
    const mark = (name: string) => {
      marks[name] = Math.round(performance.now() - t0);
    };

    const bytes = new Uint8Array(await file.arrayBuffer());
    mark('read');
    const output = await PDFDocument.load(bytes, { updateMetadata: false });
    mark('pdfLibLoaded');
    pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
    const task = pdfjs.getDocument({
      data: bytes.slice(),
      wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
      iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    });
    const source = await task.promise;
    mark('pdfjsLoaded');

    const [worker] = await engine(1);
    if (!worker) throw new Error('no worker');
    // A dense page (the cover is nearly empty) so the layer size is realistic.
    const { image, dpi } = await renderPage(source, Math.min(300, source.numPages), createCanvas);
    const { layerPdf, skew } = await recognize(worker, image, dpi);
    await worker.terminate();
    mark('oneLayerReady');

    const forms = new Map();
    const layers = [];
    for (let i = 0; i < output.getPageCount(); i++)
      layers.push(await graftLayer(output, i, layerPdf, skew, forms));
    mark('grafted');
    shareIdenticalFonts(output, layers);
    removeUnreachableObjects(output);
    mark('compacted');
    const heapBeforeSave = heapMb();
    const saved = await output.save({ useObjectStreams: false });
    mark('saved');
    await task.destroy();
    return {
      pages: output.getPageCount(),
      inputMb: +(bytes.length / 1e6).toFixed(1),
      outputMb: +(saved.length / 1e6).toFixed(1),
      layerKb: Math.round(layerPdf.length / 1e3),
      heapBeforeSaveMb: heapBeforeSave,
      heapAfterSaveMb: heapMb(),
      marksMs: marks,
    };
  },
};
