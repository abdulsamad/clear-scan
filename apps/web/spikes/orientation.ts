// Spike: detect sideways/upside-down pages without Tesseract's OSD model. When the first pass
// has low confidence, re-run cheaply at 150 dpi in the other three orientations and keep the best.
// Measures (1) detection accuracy on rotated pages, (2) how often real upright pages would trigger
// the retry, (3) what the retry costs.

import * as pdfjs from 'pdfjs-dist';
import { assets, createCanvas } from '../src/assets';
import { renderPage } from '../../../packages/core/src/render';
import { engine, rotateCanvas, scaleCanvas, syntheticPage, toPng } from './shared';

const ROTATIONS = [0, 90, 180, 270] as const;

window.spike = {
  async synthetic(seeds: number[]) {
    const [worker] = await engine(1);
    if (!worker) throw new Error('no worker');
    const rows = [];
    for (const seed of seeds) {
      for (const rotation of ROTATIONS) {
        const { canvas } = syntheticPage({ seed, dpi: 300, contentRotation: rotation, noise: 0.002 });
        const t0 = performance.now();
        const first = await worker.recognize(await toPng(canvas), {}, { text: true });
        const firstMs = performance.now() - t0;
        const small = scaleCanvas(canvas, 0.5);
        const t1 = performance.now();
        const confidences: number[] = [];
        for (const r of ROTATIONS) {
          const result = await worker.recognize(await toPng(rotateCanvas(small, r)), {}, { text: true });
          confidences.push(result.data.confidence ?? 0);
        }
        const detectMs = performance.now() - t1;
        const best = confidences.indexOf(Math.max(...confidences));
        const needed = (360 - rotation) % 360;
        rows.push({
          seed,
          rotation,
          firstPassConf: Math.round(first.data.confidence ?? 0),
          confidences: confidences.map(Math.round),
          detected: ROTATIONS[best],
          correct: ROTATIONS[best] === needed,
          firstMs: Math.round(firstMs),
          detectAllFourMs: Math.round(detectMs),
        });
      }
    }
    await worker.terminate();
    return rows;
  },

  /** First-pass confidence of real (upright) scanned pages, to set the retry threshold. */
  async real(maxPages: number) {
    const input = document.getElementById('file') as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) throw new Error('no file');
    pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfjsWorkerUrl;
    const task = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      wasmUrl: `${assets.pdfjsDataUrl}wasm/`,
      iccUrl: `${assets.pdfjsDataUrl}iccs/`,
    });
    const doc = await task.promise;
    const [worker] = await engine(1);
    if (!worker) throw new Error('no worker');
    const pages = Math.min(maxPages, doc.numPages);
    const rows = [];
    for (let n = 1; n <= pages; n++) {
      const step = Math.max(1, Math.floor(doc.numPages / pages));
      const pageNumber = Math.min(doc.numPages, 1 + (n - 1) * step);
      const { image } = await renderPage(doc, pageNumber, createCanvas);
      const result = await worker.recognize(new Blob([image]), {}, { text: true });
      const words = (result.data.text ?? '').split(/\s+/).filter((w) => /[A-Za-z0-9]{2,}/.test(w)).length;
      rows.push({ page: pageNumber, conf: Math.round(result.data.confidence ?? 0), words });
    }
    await worker.terminate();
    await task.destroy();
    return rows;
  },
};
