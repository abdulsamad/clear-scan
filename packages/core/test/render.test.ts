import { PDFDocument } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allowImageBitmaps,
  type CanvasFactory,
  READ_ANNOTATIONS,
  readingDpi,
  renderPage,
  renderPreview,
} from '../src/render';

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

/** A pdf.js document whose page is `width` x `height` points; rendering draws nothing. */
const pdfWithPage = (width: number, height: number) =>
  ({
    getPage: async () => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
      render: () => ({ promise: Promise.resolve() }),
      cleanup: () => {},
    }),
  }) as unknown as PDFDocumentProxy;

/** A blank canvas of the requested size. */
const blankCanvas = vi.fn<CanvasFactory>(
  (width, height) =>
    ({
      width,
      height,
      getContext: () => ({
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
      }),
    }) as unknown as HTMLCanvasElement,
);

/** Width and height from the rendered image's PPM header. */
async function imageSize(image: ArrayBuffer): Promise<[number, number]> {
  const header = new TextDecoder().decode(image.slice(0, 32));
  const [, width, height] = /^P6\n(\d+) (\d+)\n/.exec(header) ?? [];
  return [Number(width), Number(height)];
}

describe('renderPage', () => {
  afterEach(() => blankCanvas.mockClear());

  it('renders an ordinary page at 300 dpi', async () => {
    const { image, dpi } = await renderPage(pdfWithPage(612, 792), 1, blankCanvas);
    expect(dpi).toBe(300);
    // Each side is the viewport's (points x 300/72) rounded up, as before the side limit existed.
    expect(await imageSize(image)).toEqual([Math.ceil(612 * (300 / 72)), Math.ceil(792 * (300 / 72))]);
  });

  it('renders at the resolution it is given, not rounded, so scan pixels land one for one (ADR 38)', async () => {
    const { image, dpi } = await renderPage(pdfWithPage(612, 792), 1, blankCanvas, 205.5);
    expect(dpi).toBe(206);
    expect(await imageSize(image)).toEqual([Math.ceil(612 * (205.5 / 72)), Math.ceil(792 * (205.5 / 72))]);
  });

  it('draws the page for reading without its form fields (ADR 26)', async () => {
    const render = vi.fn(() => ({ promise: Promise.resolve() }));
    const doc = {
      getPage: async () => ({ ...(await pdfWithPage(612, 792).getPage(1)), render }),
    } as unknown as PDFDocumentProxy;
    await renderPage(doc, 1, blankCanvas);
    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({ intent: 'print', annotationMode: READ_ANNOTATIONS }),
    );
  });

  it('keeps a huge page under the pixel cap', async () => {
    const { image, dpi } = await renderPage(pdfWithPage(14400, 14400), 1, blankCanvas);
    const [width, height] = await imageSize(image);
    expect(width * height).toBeLessThanOrEqual(50e6 + 2 * width);
    expect(dpi).toBe(35);
  });

  // Tesseract refuses an image with a side over 32767 pixels, and the job then fails.
  it.each([
    ['a 3 x 120 inch receipt', 216, 8640],
    ['a tall strip also over the pixel cap', 300, 14400],
    ['a wide strip', 14400, 200],
  ])('renders %s with no side over 32767 pixels, at the dpi it was drawn at', async (_, width, height) => {
    const { image, dpi } = await renderPage(pdfWithPage(width, height), 1, blankCanvas);
    const [pixelWidth, pixelHeight] = await imageSize(image);
    expect(Math.max(pixelWidth, pixelHeight)).toBeLessThanOrEqual(32767);
    expect(Math.max(pixelWidth, pixelHeight)).toBeGreaterThan(32700);
    expect(dpi).toBe(Math.round((Math.max(pixelWidth, pixelHeight) * 72) / Math.max(width, height)));
  });
});

describe('renderPreview', () => {
  it.each([
    ['as wide as asked for', 612, 792, 1200, 1200],
    // iOS leaves a canvas over 4096 x 4096 pixels blank; a zoomed page asks for more (ADR 67).
    ['no larger than a canvas may be, in its own shape', 612, 792, 9000, null],
    ['no larger than a canvas may be, for a long strip', 216, 8640, 3000, null],
  ])('draws a page %s', async (_, width, height, asked, expected) => {
    const sizes: [number, number][] = [];
    const createCanvas: CanvasFactory = (w, h) => {
      sizes.push([w, h]);
      return {
        toBlob: (done: BlobCallback) => done(new Blob()),
      } as unknown as HTMLCanvasElement;
    };
    await renderPreview(pdfWithPage(width, height), 1, asked, createCanvas);
    const [w, h] = sizes[0] as [number, number];
    expect(w * h).toBeLessThanOrEqual(4096 * 4096);
    if (expected) expect(w).toBe(expected);
    else expect(w * h).toBeGreaterThan(0.97 * 4096 * 4096);
    expect(Math.abs(h - (w * height) / width)).toBeLessThanOrEqual(height / width + 1);
  });

  // Chromium's toBlob waits for idle time, for seconds on a busy machine.
  it('encodes the image itself when toBlob keeps it waiting', async () => {
    vi.useFakeTimers();
    try {
      const canvas = {
        toBlob: () => {},
        toDataURL: (type: string) => `data:${type};base64,${btoa('\xff\xd8jpeg')}`,
      };
      const drawn = renderPreview(
        pdfWithPage(612, 792),
        1,
        600,
        () => canvas as unknown as HTMLCanvasElement,
      );
      await vi.advanceTimersByTimeAsync(1000);
      const blob = await drawn;
      expect(blob.type).toBe('image/jpeg');
      expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([255, 216, 106, 112, 101, 103]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('readingDpi (ADR 38)', () => {
  it.each([
    ['a page with no scan', null, 300],
    ['a 600 dpi scan', 600, 300],
    ['a 300 dpi scan', 300, 300],
    ['a 205.5 dpi scan, at its own resolution', 205.5, 205.5],
    ['a 150 dpi scan', 150, 150],
    ['a 140 dpi scan, doubled', 140, 280],
    ['a 100 dpi scan, doubled', 100, 200],
    ['a 75 dpi scan, doubled', 75, 150],
    ['a 73 dpi scan, trebled', 73, 219],
    ['a 72 dpi image stretched over the page, a background', 72, 300],
    ['a 40 dpi background', 40, 300],
  ])('reads %s at the right resolution', (_, scanDpi, dpi) => {
    expect(readingDpi(scanDpi)).toBe(dpi);
  });
});

describe('renderPage hand-off to Tesseract', () => {
  /** A one-page pdf.js document of `size` points square that draws nothing. */
  const pdfjsDoc = (size: number) =>
    ({
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: size * scale, height: size * scale }),
        render: () => ({ promise: Promise.resolve() }),
        cleanup: () => {},
      }),
    }) as unknown as PDFDocumentProxy;

  /** A canvas whose every pixel reads back as RGBA (10, 20, 30, 255). */
  const createCanvas: CanvasFactory = (width, height) =>
    ({
      width,
      height,
      getContext: () => ({
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => [10, 20, 30, 255][i % 4] ?? 0),
        }),
      }),
    }) as unknown as HTMLCanvasElement;

  it('hands over the page as PPM bytes, not a Blob', async () => {
    // A Blob is read back by Tesseract.js with FileReader, which WebKit cannot do for the ~150 MB
    // image of a large (A1, A0) page; plain bytes are posted to the worker as they are.
    const { image, dpi } = await renderPage(pdfjsDoc(72), 1, createCanvas);
    expect(dpi).toBe(300);
    expect(image).toBeInstanceOf(ArrayBuffer);
    const bytes = new Uint8Array(image);
    const header = 'P6\n300 300\n255\n';
    expect(new TextDecoder().decode(bytes.subarray(0, header.length))).toBe(header);
    expect(bytes.length).toBe(header.length + 300 * 300 * 3);
    expect([...bytes.subarray(header.length, header.length + 6)]).toEqual([10, 20, 30, 10, 20, 30]);
    expect([...bytes.subarray(-3)]).toEqual([10, 20, 30]);
  });
});
