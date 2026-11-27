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
  // 'print' intent: pdf.js then skips requestAnimationFrame, which pauses in background tabs.
  await page.render({ canvas, viewport, intent: 'print' }).promise;
  page.cleanup();
  const image = toPPM(canvas);
  canvas.width = 0;
  canvas.height = 0; // release the bitmap now
  return { image, dpi: Math.round(scale * 72) };
}

function toPPM(canvas: HTMLCanvasElement): Blob {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is not available');
  const rgba = context.getImageData(0, 0, width, height).data;
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + width * height * 3);
  out.set(header);
  for (let s = 0, d = header.length; s < rgba.length; s += 4, d += 3) {
    out[d] = rgba[s] ?? 0;
    out[d + 1] = rgba[s + 1] ?? 0;
    out[d + 2] = rgba[s + 2] ?? 0;
  }
  return new Blob([out]);
}
