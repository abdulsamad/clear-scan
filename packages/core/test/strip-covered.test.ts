import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cleanPage, decodeStream, type FormMemo } from '../src/strip/page';

const TEXT = 'BT /F0 10 Tf 72 700 Td (OldScannerText) Tj ET';
const FULL = 'q 612 0 0 792 0 0 cm /Im0 Do Q';
const VIEW = { x: 0, y: 0, width: 612, height: 792 };

/** A one-page document drawing `content`, with an image Im0 (`image` adds entries to its dictionary). */
async function page(content: string, image: Record<string, unknown> = {}) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const im0 = context.register(
    context.stream(new Uint8Array([128]), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 1,
      Height: 1,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
      ...image,
    }),
  );
  const pdfPage = doc.addPage([612, 792]);
  pdfPage.node.set(PDFName.of('Contents'), context.register(context.stream(content)));
  pdfPage.node.set(
    PDFName.of('Resources'),
    context.obj({ XObject: { Im0: im0 }, ExtGState: { GS0: context.obj({ CA: 1 }) } }),
  );
  /** Cleans the page as assembly does, and returns its content. */
  const cleaned = (view: typeof VIEW | null = VIEW) => {
    cleanPage(doc, pdfPage.node, new Map() as FormMemo, view ?? undefined);
    return new TextDecoder().decode(
      decodeStream(context.lookup(pdfPage.node.get(PDFName.of('Contents')))) ?? undefined,
    );
  };
  return { doc, cleaned };
}

describe('text under an opaque image that covers the page (ADR 33)', () => {
  it('removes visible text drawn before the image, and keeps the image', async () => {
    const result = (await page(`${TEXT} ${FULL}`)).cleaned();
    expect(result).not.toContain('OldScannerText');
    expect(result).toContain('/Im0 Do');
  });

  it.each([
    ['an indexed image', { ColorSpace: ['Indexed', 'DeviceRGB', 0, 0] }],
    ['an ICC-based image', { ColorSpace: ['ICCBased', 0] }],
    ['a JPEG 2000 image with its own colour space', { Filter: 'JPXDecode', ColorSpace: undefined }],
  ])('also under %s', async (_, image) => {
    expect((await page(`${TEXT} ${FULL}`, image)).cleaned()).not.toContain('OldScannerText');
  });

  it('also after an optional-content section has ended', async () => {
    const result = (await page(`/OC /L1 BDC /Span BMC EMC EMC ${TEXT} ${FULL}`)).cleaned();
    expect(result).not.toContain('OldScannerText');
  });

  it('also when the image is turned a quarter, still covering the page', async () => {
    const result = (await page(`${TEXT} q 0 792 -612 0 612 0 cm /Im0 Do Q`)).cleaned();
    expect(result).not.toContain('OldScannerText');
  });

  it.each([
    ['text drawn after the image', `${FULL} ${TEXT}`, {}],
    ['an image covering half the page', `${TEXT} q 612 0 0 396 0 0 cm /Im0 Do Q`, {}],
    ['an image with a soft mask', `${TEXT} ${FULL}`, { SMask: 'X' }],
    ['an image with a colour key mask', `${TEXT} ${FULL}`, { Mask: [0, 10] }],
    ['a stencil mask', `${TEXT} ${FULL}`, { ImageMask: true }],
    ['an image in optional content', `${TEXT} ${FULL}`, { OC: 'X' }],
    ['a graphics state set before the image', `/GS0 gs ${TEXT} ${FULL}`, {}],
    ['a clip in effect at the image', `${TEXT} 0 0 100 100 re W n ${FULL}`, {}],
    ['an image in a layer that can be switched off', `${TEXT} /OC /L1 BDC ${FULL} EMC`, {}],
    ['an image in a section nested in a layer', `${TEXT} /OC /L1 BDC /Span BMC EMC ${FULL} EMC`, {}],
    ['a text clip (mode 7) in effect at the image', `${TEXT} BT 7 Tr /F0 10 Tf (Clip) Tj ET ${FULL}`, {}],
    ['a text clip (mode 5) in effect at the image', `${TEXT} BT 5 Tr /F0 10 Tf (Clip) Tj ET ${FULL}`, {}],
    [
      'an image in a Separation colour space',
      `${TEXT} ${FULL}`,
      { ColorSpace: ['Separation', 'None', 'DeviceGray', 0] },
    ],
    [
      'an image in a DeviceN colour space',
      `${TEXT} ${FULL}`,
      { ColorSpace: ['DeviceN', ['None'], 'DeviceGray', 0] },
    ],
    [
      'an indexed Separation image',
      `${TEXT} ${FULL}`,
      { ColorSpace: ['Indexed', ['Separation', 'None', 'DeviceGray', 0], 0, 0] },
    ],
    ['an image in a named colour space', `${TEXT} ${FULL}`, { ColorSpace: 'CS0' }],
    ['clip-mode text (mode 7) before the image', `BT 7 Tr /F0 10 Tf (OldScannerText) Tj ET ${FULL}`, {}],
  ])('keeps the text with %s', async (_, content, image) => {
    expect((await page(content, image)).cleaned()).toContain('OldScannerText');
  });

  it('removes nothing when the page area is not given', async () => {
    expect((await page(`${TEXT} ${FULL}`)).cleaned(null)).toContain('OldScannerText');
  });
});
