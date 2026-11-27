// Shared helpers for M0 spike harnesses (dev server only; not part of the production build).
// Each spike page exposes `window.spike.run(...)`, driven by tools/spikes/*.spike.ts.

import { assets } from '../src/assets';
import { startWorkers, type TesseractWorker } from '../../../packages/core/src/engine/tesseract';
import { loadModels } from '../../../packages/core/src/langs/models';

/** Plain sentences written for this project (no third-party text), used as OCR ground truth. */
export const SENTENCES = [
  'The quick brown fox jumps over the lazy dog near the river bank.',
  'Pack my box with five dozen liquor jugs before the market closes.',
  'Registration number 4815162342 was filed on the third of March.',
  'Please send the signed copy to the office at 221 Baker Street.',
  'Our quarterly report shows revenue grew by eleven percent overall.',
  'The applicant must provide proof of address and a valid passport.',
  'Bright vixens jump while dozy fowl quack in the misty morning.',
  'Invoice 2026-0417 is due within thirty days of the issue date.',
  'Heavy rain delayed the shipment of 340 boxes to the northern depot.',
  'A careful reader will notice that every line here is different.',
  'Contact the registrar by email at records@example.org for details.',
  'The committee approved the budget after a long afternoon meeting.',
  'Seven wizards quickly jumped over the bright yellow fence today.',
  'Each page was scanned at a low resolution and saved as a JPEG.',
  'The warehouse on Elm Road opens at nine and closes at half past five.',
  'Unit price: 12.50 per item, minimum order of 24 items per carton.',
];

/** Deterministic PRNG (mulberry32) so synthetic pages are identical on every run. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticPage {
  canvas: HTMLCanvasElement;
  truth: string;
}

/**
 * Letter-size page of text at `dpi`. `contentRotation` turns the whole page content (a sideways
 * scan); `skewDeg` tilts it slightly (a crooked scan); `noise` sprinkles salt-and-pepper pixels.
 */
export function syntheticPage(opts: {
  seed: number;
  dpi: number;
  lines?: number;
  contentRotation?: 0 | 90 | 180 | 270;
  skewDeg?: number;
  noise?: number;
}): SyntheticPage {
  const { seed, dpi, lines = 14, contentRotation = 0, skewDeg = 0, noise = 0 } = opts;
  const random = rng(seed);
  const text = Array.from(
    { length: lines },
    (_, i) => SENTENCES[(seed * 7 + i) % SENTENCES.length] as string,
  );
  const w = Math.round(8.5 * dpi);
  const h = Math.round(11 * dpi);
  const quarter = contentRotation % 180 !== 0;
  const canvas = document.createElement('canvas');
  canvas.width = quarter ? h : w;
  canvas.height = quarter ? w : h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(((contentRotation + skewDeg) * Math.PI) / 180);
  ctx.translate(-w / 2, -h / 2);
  ctx.fillStyle = '#111';
  ctx.font = `${Math.round((11 / 72) * dpi)}px Georgia, "Times New Roman", serif`;
  text.forEach((line, i) => {
    ctx.fillText(line, dpi, dpi + i * ((24 / 72) * dpi));
  });
  ctx.restore();
  if (noise > 0) {
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let p = 0; p < image.data.length; p += 4) {
      if (random() < noise) {
        const v = random() < 0.5 ? 0 : 255;
        image.data[p] = v;
        image.data[p + 1] = v;
        image.data[p + 2] = v;
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  return { canvas, truth: text.join('\n') };
}

/** Rotate a canvas clockwise by a multiple of 90 degrees. */
export function rotateCanvas(source: HTMLCanvasElement, degrees: 0 | 90 | 180 | 270): HTMLCanvasElement {
  if (degrees === 0) return source;
  const out = document.createElement('canvas');
  const quarter = degrees % 180 !== 0;
  out.width = quarter ? source.height : source.width;
  out.height = quarter ? source.width : source.height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

/** Downscale a canvas by `factor` (e.g. 0.5 turns 300 dpi into 150 dpi). */
export function scaleCanvas(source: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.round(source.width * factor);
  out.height = Math.round(source.height * factor);
  out.getContext('2d')?.drawImage(source, 0, 0, out.width, out.height);
  return out;
}

export const toPng = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'),
  );

export async function engine(count = 1): Promise<TesseractWorker[]> {
  return startWorkers(count, assets.tesseract, await loadModels(['eng'], assets.modelsUrl));
}

/** Character error rate: edit distance / length of the reference, after collapsing whitespace. */
export function cer(hypothesis: string, reference: string): number {
  const a = hypothesis.replace(/\s+/g, ' ').trim();
  const b = reference.replace(/\s+/g, ' ').trim();
  if (!b.length) return a.length ? 1 : 0;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return (previous[b.length] ?? 0) / b.length;
}

declare global {
  interface Window {
    spike: Record<string, (...args: never[]) => Promise<unknown>>;
  }
}
