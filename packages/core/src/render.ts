import type { PDFDocumentProxy } from 'pdfjs-dist';

export const TARGET_DPI = 300;
/** Keep very large pages under browser canvas limits. */
const MAX_PIXELS = 50e6;

/** Supplies a drawing surface. In the browser: `(w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })`. */
export type CanvasFactory = (width: number, height: number) => HTMLCanvasElement;

export interface RenderedPage {
  /** Plain RGB (PPM) image: no alpha channel for Leptonica to trip over, and no PNG encoding cost. */
  image: Blob;
  dpi: number;
}

export async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  createCanvas: CanvasFactory,
): Promise<RenderedPage> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  let scale = TARGET_DPI / 72;
  const pixels = base.width * base.height * scale * scale;
  if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  // 'print' intent: pdf.js then skips requestAnimationFrame, which pauses in background tabs. It
  // would instead run the whole page in one go; onContinue lets input and paint in between its
  // ~15 ms drawing chunks, so the page stays responsive while pages render.
  const task = page.render({ canvas, viewport, intent: 'print' });
  task.onContinue = (next: () => void) => void yieldToMain().then(next);
  await task.promise;
  page.cleanup();
  const image = await toPPM(canvas);
  canvas.width = 0;
  canvas.height = 0; // release the bitmap now
  return { image, dpi: Math.round(scale * 72) };
}

/** Rows read and converted per step; a 300 dpi letter page is about 13 steps of a few ms each. */
const BAND_ROWS = 256;

async function toPPM(canvas: HTMLCanvasElement): Promise<Blob> {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is not available');
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * 3);
  out.set(header);
  // In bands rather than one getImageData of the whole page (~100 ms at 300 dpi), yielding between
  // them. The bytes are identical either way.
  for (let y = 0, d = header.length; y < height; y += BAND_ROWS) {
    const rgba = context.getImageData(0, y, width, Math.min(BAND_ROWS, height - y)).data;
    for (let s = 0; s < rgba.length; s += 4, d += 3) {
      out[d] = rgba[s] ?? 0;
      out[d + 1] = rgba[s + 1] ?? 0;
      out[d + 2] = rgba[s + 2] ?? 0;
    }
    await yieldToMain();
  }
  return new Blob([out]);
}

/**
 * Give the browser a turn (input, paint) before continuing. A MessageChannel round trip rather than
 * setTimeout, which hidden tabs throttle to as little as once a minute.
 */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}
