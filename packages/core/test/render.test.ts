import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowImageBitmaps, type CanvasFactory } from '../src/render';

async function docWithImage(width: number, height: number): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.context.register(
    doc.context.stream('', { Type: 'XObject', Subtype: 'Image', Width: width, Height: height }),
  );
  return doc;
}

/** A canvas whose read-back pixel is drawn (`works`) or stays blank, as over the canvas limit. */
const canvasFactory = (works: boolean) =>
  vi.fn<CanvasFactory>(
    () =>
      ({
        width: 0,
        height: 0,
        getContext: () => ({
          fillRect: () => {},
          getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, works ? 255 : 0]) }),
        }),
      }) as unknown as HTMLCanvasElement,
  );

describe('allowImageBitmaps', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps pdf.js defaults outside WebKit', async () => {
    vi.stubGlobal('navigator', { vendor: 'Google Inc.' });
    const createCanvas = canvasFactory(false);
    expect(allowImageBitmaps(await docWithImage(10_000, 10_000), createCanvas)).toBe(true);
    expect(createCanvas).not.toHaveBeenCalled();
  });

  it('uses plain pixel data in WebKit when every image fits any canvas', async () => {
    vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' });
    const createCanvas = canvasFactory(false);
    expect(allowImageBitmaps(await docWithImage(2550, 3300), createCanvas)).toBe(false);
    expect(createCanvas).not.toHaveBeenCalled();
  });

  it('uses plain pixel data in WebKit when a large image still fits this browser canvas', async () => {
    vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' });
    const createCanvas = canvasFactory(true);
    expect(allowImageBitmaps(await docWithImage(5100, 6600), createCanvas)).toBe(false);
    expect(createCanvas).toHaveBeenCalledWith(5100, 6600);
  });

  it('keeps bitmaps in WebKit when an image is too big for a canvas, so pdf.js shrinks it', async () => {
    vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' });
    expect(allowImageBitmaps(await docWithImage(5100, 6600), canvasFactory(false))).toBe(true);
  });
});
