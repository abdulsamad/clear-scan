import { deflateSync } from 'node:zlib';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  type PDFPage,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { analysePage } from '../src/classify';
import {
  DEFAULT_IMAGE_DPI,
  imageKind,
  imagesToPdf,
  jpegInfo,
  orientationMatrix,
  pageSize,
  readPng,
  withoutMetadata,
} from '../src/images';
import { OcrError } from '../src/open';
import { readingDpi } from '../src/render';

// --- Generated images: headers built byte by byte, never real photos or scans ----------------------

const u16 = (n: number) => [n >> 8, n & 0xff];
const u32 = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** A segment: marker, length, contents. */
const segment = (marker: number, contents: number[]) => [
  0xff,
  marker,
  ...u16(contents.length + 2),
  ...contents,
];

/** EXIF (big-endian TIFF) with an orientation and, optionally, a resolution in dpi. */
function exif(orientation: number, dpi?: number): number[] {
  const entries: number[][] = [[0x0112, 3, 1, orientation << 16]];
  const count = dpi === undefined ? 1 : 4;
  const valuesAt = 8 + 2 + count * 12 + 4; // after the directory and its next-directory pointer
  if (dpi !== undefined) {
    entries.push([0x011a, 5, 1, valuesAt], [0x011b, 5, 1, valuesAt + 8], [0x0128, 3, 1, 2 << 16]);
  }
  const tiff = [
    ...text('MM'),
    ...u16(42),
    ...u32(8),
    ...u16(count),
    ...entries.flatMap(([tag, type, n, value]) => [...u16(tag!), ...u16(type!), ...u32(n!), ...u32(value!)]),
    ...u32(0),
    ...(dpi === undefined ? [] : [...u32(dpi), ...u32(1), ...u32(dpi), ...u32(1)]),
  ];
  return segment(0xe1, [...text('Exif\0\0'), ...tiff]);
}

/** JFIF with a density in dots per inch (units 1) or per centimetre (units 2). */
const jfif = (density: number, units = 1) =>
  segment(0xe0, [...text('JFIF\0'), 1, 2, units, ...u16(density), ...u16(density), 0, 0]);

/**
 * A JPEG's headers around no real image data: enough for the parsers here and for pdf-lib, which
 * embeds a JPEG's bytes without decoding them.
 */
function jpeg(width: number, height: number, ...segments: number[][]): Uint8Array {
  const frame = segment(0xc0, [8, ...u16(height), ...u16(width), 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Uint8Array.from([0xff, 0xd8, ...segments.flat(), ...frame, 0xff, 0xd9]);
}

function crc32(bytes: number[]): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}
const chunk = (type: string, data: number[]) => [
  ...u32(data.length),
  ...text(type),
  ...data,
  ...u32(crc32([...text(type), ...data])),
];

/** A real grey PNG (every pixel `shade`), with a pHYs resolution if `dpi` is given. */
function png(width: number, height: number, dpi?: number, shade = 128): Uint8Array {
  const rows = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) rows.fill(shade, y * (width + 1) + 1, (y + 1) * (width + 1));
  const perMetre = dpi === undefined ? 0 : Math.round(dpi / 0.0254);
  return Uint8Array.from([
    0x89,
    ...text('PNG\r\n\x1a\n'),
    ...chunk('IHDR', [...u32(width), ...u32(height), 8, 0, 0, 0, 0]),
    ...(dpi === undefined ? [] : chunk('pHYs', [...u32(perMetre), ...u32(perMetre), 1])),
    ...chunk('IDAT', [...deflateSync(rows)]),
    ...chunk('IEND', []),
  ]);
}

const RIFF_WEBP = Uint8Array.from([...text('RIFF'), 0, 0, 0, 0, ...text('WEBPVP8 ')]);

// --- Reading a made PDF back ------------------------------------------------------------------------

/** The page's drawing: the matrix it sets and the image it draws (with that image's dictionary). */
function drawing(page: PDFPage) {
  const contents = page.node.Contents();
  const stream = contents instanceof PDFArray ? contents.lookup(0) : contents;
  if (!(stream instanceof PDFRawStream)) throw new Error('No content stream');
  const ops = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  const match = /([-\d. ]+) cm\s*\/(\S+) Do/.exec(ops);
  if (!match) throw new Error(`Unexpected content: ${ops}`);
  const matrix = match[1]!.trim().split(/\s+/).map(Number);
  const xObjects = page.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
  const ref = xObjects?.get(PDFName.of(match[2]!));
  const image = ref instanceof PDFRef ? page.doc.context.lookup(ref) : null;
  if (!(image instanceof PDFRawStream)) throw new Error('No image');
  return { matrix, image };
}

const size = (page: PDFPage) => [page.getWidth(), page.getHeight()].map((n) => Math.round(n * 100) / 100);

describe('imageKind', () => {
  it('tells JPEG, PNG and WebP apart by their bytes, not their names', () => {
    expect(imageKind(jpeg(10, 10))).toBe('jpeg');
    expect(imageKind(png(2, 2))).toBe('png');
    expect(imageKind(RIFF_WEBP)).toBe('webp');
    expect(imageKind(Uint8Array.from(text('%PDF-1.7')))).toBeNull();
    expect(imageKind(new Uint8Array())).toBeNull();
  });
});

describe('jpegInfo', () => {
  it('reads EXIF orientation and resolution', () => {
    expect(jpegInfo(jpeg(10, 10, exif(6, 200)))).toEqual({ orientation: 6, dpi: { x: 200, y: 200 } });
  });

  it("prefers JFIF's density, and reads dots per centimetre", () => {
    expect(jpegInfo(jpeg(10, 10, jfif(400), exif(1, 150))).dpi).toEqual({ x: 400, y: 400 });
    const perCm = jpegInfo(jpeg(10, 10, jfif(118, 2))).dpi;
    expect(perCm?.x).toBeCloseTo(299.72);
  });

  it("ignores phones' placeholder 72 dpi and resolutions no scanner makes", () => {
    expect(jpegInfo(jpeg(10, 10, exif(1, 72))).dpi).toBeNull();
    expect(jpegInfo(jpeg(10, 10, jfif(72))).dpi).toBeNull();
    expect(jpegInfo(jpeg(10, 10, jfif(60000))).dpi).toBeNull();
  });

  it("leaves out a JPEG's metadata, keeping what decoders read and the image data", () => {
    const icc = segment(0xe2, [...text('ICC_PROFILE\0'), 1, 1, 9, 9]);
    const adobe = segment(0xee, [...text('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
    const xmp = segment(0xe1, [...text('http://ns.adobe.com/xap/1.0/\0'), ...text('<x/>')]);
    const iptc = segment(0xed, [...text('Photoshop 3.0\0'), 1, 2, 3]);
    const mpf = segment(0xe2, [...text('MPF\0'), 1, 2, 3, 4]); // other images in the file
    const comment = segment(0xfe, text('taken at home'));
    const kept = [...jfif(300), ...icc, ...adobe];
    const stripped = withoutMetadata(jpeg(40, 30, jfif(300), exif(6), icc, mpf, xmp, adobe, iptc, comment));
    expect(stripped).toEqual(jpeg(40, 30, kept));
    const plain = jpeg(40, 30, kept);
    expect(withoutMetadata(plain)).toBe(plain); // nothing to leave out: the same bytes, not a copy
    // A JFIF segment with a thumbnail goes too: the thumbnail can show what was cropped out.
    const thumbnail = segment(0xe0, [...text('JFIF\0'), 1, 2, 1, 0, 72, 0, 72, 1, 1, 0, 0, 0]);
    expect(withoutMetadata(jpeg(40, 30, thumbnail))).toEqual(jpeg(40, 30));
  });

  it('follows a JPEG through its scans to its end, and leaves out what comes after', () => {
    const scan = (data: number[]) => [...segment(0xda, [1, 1, 0, 0, 63, 0]), ...data];
    // Entropy-coded data with a stuffed 0xff and a restart marker, which don't end the scan.
    const first = scan([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
    const second = scan([0x78, 0x9a]);
    const comment = segment(0xfe, text('between scans'));
    const frame = segment(0xc2, [8, 0, 30, 0, 40, 1, 1, 0x11, 0]);
    const whole = [0xff, 0xd8, ...frame, ...first, ...comment, ...second, 0xff, 0xd9];
    const trailer = text('a video the phone appended');
    expect(withoutMetadata(Uint8Array.from([...whole, ...trailer]))).toEqual(
      Uint8Array.from([0xff, 0xd8, ...frame, ...first, ...second, 0xff, 0xd9]),
    );
    // Cut short: it can't be followed to its end, so it is decoded instead (see embed).
    expect(() => withoutMetadata(Uint8Array.from(whole.slice(0, -4)))).toThrow();
  });

  it('reads nothing from a JPEG without metadata, or with broken EXIF', () => {
    expect(jpegInfo(jpeg(10, 10))).toEqual({ orientation: 1, dpi: null });
    const broken = segment(0xe1, [...text('Exif\0\0'), ...text('MM'), 0, 42, 0, 0, 0xff, 0xff]);
    expect(jpegInfo(jpeg(10, 10, broken))).toEqual({ orientation: 1, dpi: null });
    expect(jpegInfo(jpeg(10, 10, exif(9)))).toEqual({ orientation: 1, dpi: null });
  });
});

describe('readPng', () => {
  it('reads the header, the resolution and the compressed data', () => {
    const read = readPng(png(3, 2, 200));
    expect(read).toMatchObject({ width: 3, height: 2, bitDepth: 8, colorType: 0, transparent: false });
    expect(read?.dpi?.x).toBeCloseTo(200, 0);
    expect(read?.data.length).toBeGreaterThan(0);
    expect(readPng(png(3, 2))?.dpi).toBeNull();
    expect(readPng(png(3, 2).subarray(0, 40))).toBeNull();
  });
});

describe('orientationMatrix', () => {
  /** Where the stored image's corners land on a 20 x 10 page: top-left, top-right, bottom-left. */
  const corners = (orientation: number) => {
    const [a, b, c, d, e, f] = orientationMatrix(orientation, 20, 10);
    // In the unit square, the stored top-left is (0, 1), top-right (1, 1), bottom-left (0, 0).
    return [
      [0, 1],
      [1, 1],
      [0, 0],
    ].map(([u, v]) => [a * u! + c * v! + e, b * u! + d * v! + f]);
  };

  it('draws each EXIF orientation the right way up, filling the page', () => {
    // As seen on the page (y up): where the stored image's top-left, top-right and bottom-left go.
    expect(corners(1)).toEqual([
      [0, 10],
      [20, 10],
      [0, 0],
    ]);
    expect(corners(2)).toEqual([
      [20, 10],
      [0, 10],
      [20, 0],
    ]); // mirrored
    expect(corners(3)).toEqual([
      [20, 0],
      [0, 0],
      [20, 10],
    ]); // upside down
    expect(corners(4)).toEqual([
      [0, 0],
      [20, 0],
      [0, 10],
    ]); // mirrored top to bottom
    expect(corners(5)).toEqual([
      [0, 10],
      [0, 0],
      [20, 10],
    ]); // transposed
    expect(corners(6)).toEqual([
      [20, 10],
      [20, 0],
      [0, 10],
    ]); // stored top row becomes the right side
    expect(corners(7)).toEqual([
      [20, 0],
      [20, 10],
      [0, 0],
    ]);
    expect(corners(8)).toEqual([
      [0, 0],
      [0, 10],
      [20, 0],
    ]); // stored top row becomes the left side
  });
});

describe('pageSize', () => {
  it('uses the recorded resolution, else 300 dpi', () => {
    expect(pageSize({ width: 1700, height: 2200 }, 1, { x: 200, y: 200 })).toEqual({
      width: 612,
      height: 792,
    });
    expect(pageSize({ width: 2550, height: 3300 }, 1, null)).toEqual({ width: 612, height: 792 });
    expect(DEFAULT_IMAGE_DPI).toBe(300);
  });

  it('swaps the sides of an image stored on its side', () => {
    expect(pageSize({ width: 3300, height: 2550 }, 6, null)).toEqual({ width: 612, height: 792 });
    expect(pageSize({ width: 3300, height: 2550 }, 8, null)).toEqual({ width: 612, height: 792 });
    expect(pageSize({ width: 3300, height: 2550 }, 3, null)).toEqual({ width: 792, height: 612 });
  });

  it('keeps a very long image within the 200-inch page side readers accept', () => {
    const { width, height } = pageSize({ width: 100, height: 120_000 }, 1, null);
    expect(height).toBeCloseTo(14400);
    expect(width).toBeCloseTo(12);
  });
});

describe('imagesToPdf', () => {
  it('makes one page per image, in the order given', async () => {
    const pdf = await imagesToPdf([
      { name: 'b.png', bytes: png(600, 300) },
      { name: 'a.jpg', bytes: jpeg(300, 600) },
      { name: 'c.png', bytes: png(150, 150) },
    ]);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPages().map(size)).toEqual([
      [144, 72],
      [72, 144],
      [36, 36],
    ]);
  });

  it("embeds a JPEG's own image data, without its EXIF, and turns it upright as EXIF said", async () => {
    const bytes = jpeg(400, 300, exif(6, 100));
    const doc = await PDFDocument.load(await imagesToPdf([{ name: 'phone.jpg', bytes }]));
    const [page] = doc.getPages();
    // 400 x 300 pixels at 100 dpi, stored on its side: 3 x 4 inches as seen.
    expect(size(page!)).toEqual([216, 288]);
    const { matrix, image } = drawing(page!);
    expect(matrix).toEqual([0, -288, 216, 0, 0, 288]);
    expect(image.dict.get(PDFName.of('Filter'))?.toString()).toBe('/DCTDecode');
    expect(image.getContents()).toEqual(jpeg(400, 300)); // the same JPEG, its EXIF segment left out
  });

  it("keeps a PNG's compressed data as it is, read with PNG's row filters", async () => {
    const bytes = png(30, 20, 150);
    const doc = await PDFDocument.load(await imagesToPdf([{ name: 'scan.png', bytes }]));
    const [page] = doc.getPages();
    expect(size(page!)).toEqual([14.4, 9.6]);
    const { matrix, image } = drawing(page!);
    expect(matrix.map((n) => Math.round(n * 100) / 100)).toEqual([14.4, 0, 0, 9.6, 0, 0]);
    expect(image.getContents()).toEqual(readPng(bytes)?.data);
    const parms = image.dict.lookup(PDFName.of('DecodeParms'), PDFDict);
    expect(parms.lookup(PDFName.of('Predictor'), PDFNumber).asNumber()).toBe(15);
    expect(parms.lookup(PDFName.of('Columns'), PDFNumber).asNumber()).toBe(30);
  });

  it('keeps the pixels a PDF reader decodes from a kept PNG', async () => {
    const pdf = await imagesToPdf([{ name: 'grey.png', bytes: png(5, 3, undefined, 77) }]);
    const task = getDocument({ data: pdf, verbosity: 0 });
    const page = await (await task.promise).getPage(1);
    const ops = await page.getOperatorList();
    const at = ops.fnArray.indexOf(OPS.paintImageXObject);
    const id = (ops.argsArray[at] as [string])[0];
    const image = await new Promise<{ width: number; height: number; data: Uint8Array }>((resolve) =>
      page.objs.get(id, resolve),
    );
    await task.destroy();
    expect([image.width, image.height]).toEqual([5, 3]);
    // pdf.js hands grey images over as RGB.
    expect(new Set(image.data)).toEqual(new Set([77]));
  });

  it('is read at the scan resolution the image records (ADR 38)', async () => {
    const pdf = await imagesToPdf([
      { name: '200.png', bytes: png(400, 500, 200) },
      { name: 'unknown.png', bytes: png(600, 600) },
    ]);
    const task = getDocument({ data: pdf, verbosity: 0 });
    const doc = await task.promise;
    const dpis = [];
    for (const n of [1, 2]) dpis.push((await analysePage(await doc.getPage(n))).scanDpi);
    await task.destroy();
    expect(dpis.map((dpi) => Math.round(dpi ?? 0))).toEqual([200, 300]);
    expect(dpis.map((dpi) => Math.round(readingDpi(dpi)))).toEqual([200, 300]);
  });

  it("decodes what PDF can't hold, such as WebP, and stores its pixels losslessly", async () => {
    const decoded = { width: 2, height: 1, rgb: Uint8Array.from([255, 0, 0, 0, 0, 255]) };
    const seen: Uint8Array[] = [];
    const pdf = await imagesToPdf([{ name: 'photo.webp', bytes: RIFF_WEBP }], {
      decode: async (bytes) => {
        seen.push(bytes);
        return decoded;
      },
    });
    expect(seen).toEqual([RIFF_WEBP]);
    const doc = await PDFDocument.load(pdf);
    const [page] = doc.getPages();
    expect(size(page!)).toEqual([0.48, 0.24]);
    const { image } = drawing(page!);
    expect(image.dict.get(PDFName.of('ColorSpace'))?.toString()).toBe('/DeviceRGB');
    expect(decodePDFRawStream(image).decode()).toEqual(decoded.rgb);
  });

  it('decodes a JPEG cut short, rather than keep metadata it cannot get past', async () => {
    const cut = jpeg(4, 2, exif(1)).subarray(0, -2); // no end-of-image marker
    const seen: Uint8Array[] = [];
    await imagesToPdf([{ name: 'cut.jpg', bytes: cut }], {
      decode: async (input) => {
        seen.push(input);
        return { width: 4, height: 2, rgb: new Uint8Array(24) };
      },
    });
    expect(seen).toEqual([cut]);
  });

  it('decodes a PNG with transparency with the browser, keeping its resolution', async () => {
    // Grey with alpha, one row of two pixels (after its filter byte), at 200 dpi.
    const perMetre = u32(Math.round(200 / 0.0254));
    const bytes = Uint8Array.from([
      0x89,
      ...text('PNG\r\n\x1a\n'),
      ...chunk('IHDR', [...u32(2), ...u32(1), 8, 4, 0, 0, 0]),
      ...chunk('pHYs', [...perMetre, ...perMetre, 1]),
      ...chunk('IDAT', [...deflateSync(Uint8Array.from([0, 128, 255, 128, 0]))]),
      ...chunk('IEND', []),
    ]);
    const decoded = { width: 2, height: 1, rgb: Uint8Array.from([128, 128, 128, 255, 255, 255]) };
    const seen: Uint8Array[] = [];
    const pdf = await imagesToPdf([{ name: 'scan.png', bytes }], {
      decode: async (input) => {
        seen.push(input);
        return decoded;
      },
    });
    expect(seen).toEqual([bytes]);
    const [page] = (await PDFDocument.load(pdf)).getPages();
    expect(size(page!)).toEqual([0.72, 0.36]);
    expect(decodePDFRawStream(drawing(page!).image).decode()).toEqual(decoded.rgb);
  });

  it('makes the same bytes from the same images, so a job can resume', async () => {
    const images = [
      { name: 'a.jpg', bytes: jpeg(300, 600, exif(3)) },
      { name: 'b.png', bytes: png(50, 50, 200) },
    ];
    expect(await imagesToPdf(images)).toEqual(await imagesToPdf(images));
  });

  it('names an image it cannot read, in words for people', async () => {
    const attempt = imagesToPdf([
      { name: 'fine.png', bytes: png(10, 10) },
      { name: 'notes.txt', bytes: Uint8Array.from(text('hello')) },
    ]);
    await expect(attempt).rejects.toBeInstanceOf(OcrError);
    await expect(attempt).rejects.toThrow(/^notes\.txt can't be read/);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      imagesToPdf([{ name: 'a.png', bytes: png(10, 10) }], { signal: controller.signal }),
    ).rejects.toThrow(/abort/i);
  });
});
