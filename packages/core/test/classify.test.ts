import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  PDFName,
  PDFNumber,
  popGraphicsState,
  pushGraphicsState,
  StandardFonts,
} from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { analysePage, MIN_VISIBLE_GLYPHS, type PageContent, repeatsVisibleText } from '../src/classify';

const FIELD_VALUE = 'A long answer typed into a form field, well over fifty letters.';

/** pdf.js's copy of a one-page PDF built by `draw`. */
async function pdfjsPage(draw: (doc: PDFDocument) => Promise<void>) {
  const doc = await PDFDocument.create();
  await draw(doc);
  const pdf = await getDocument({ data: await doc.save(), verbosity: 0 }).promise;
  return pdf.getPage(1);
}

async function pageWithFilledField(doc: PDFDocument): Promise<void> {
  const page = doc.addPage([612, 792]);
  const field = doc.getForm().createTextField('answer');
  field.setText(FIELD_VALUE);
  field.addToPage(page, { x: 50, y: 600, width: 500, height: 30 });
}

describe('analysePage', () => {
  it('counts the visible text of the page itself', async () => {
    const page = await pdfjsPage(async (doc) => {
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage([612, 792]).drawText(FIELD_VALUE, { x: 50, y: 600, size: 12, font });
    });
    const content = await analysePage(page);
    expect(content.visibleGlyphs).toBe(FIELD_VALUE.replace(/\s/g, '').length);
    expect(content.visibleText).toBe(FIELD_VALUE.replace(/\s/g, ''));
  });

  it("does not count a form field's value, which OCR does not read either (ADR 26)", async () => {
    const page = await pdfjsPage(pageWithFilledField);
    // The field does draw its value when printed with pdf.js's defaults...
    const printed = await page.getOperatorList({ intent: 'print' });
    expect(printed.fnArray).toContain(OPS.showText);
    // ...but what is read leaves it out.
    expect((await analysePage(page)).visibleGlyphs).toBe(0);
  });
});

describe('analysePage: the resolution of the scan (ADR 38)', () => {
  /** An image of `width` x `height` pixels: grey, or a stencil mask with `{ ImageMask: true }`. */
  type Image = [width: number, height: number, extra?: Record<string, unknown>];

  /** pdf.js's copy of a one-inch page drawing `content` with images Im0, Im1, ... */
  const scanPage = (content: string, images: Image[], userUnit?: number) =>
    pdfjsPage(async (doc) => {
      const { context } = doc;
      const xObjects = images.map(([width, height, extra = {}]) => {
        const mask = extra.ImageMask === true;
        const data = new Uint8Array(mask ? Math.ceil(width / 8) * height : width * height).fill(128);
        const dict = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ...extra };
        const colour = mask ? { BitsPerComponent: 1 } : { ColorSpace: 'DeviceGray', BitsPerComponent: 8 };
        return context.register(context.stream(data, { ...dict, ...colour }));
      });
      const page = doc.addPage([72, 72]);
      page.node.set(PDFName.of('Contents'), context.register(context.stream(content)));
      page.node.set(
        PDFName.of('Resources'),
        context.obj({ XObject: Object.fromEntries(xObjects.map((ref, i) => [`Im${i}`, ref])) }),
      );
      if (userUnit) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));
    });
  const scanDpi = async (...args: Parameters<typeof scanPage>) =>
    (await analysePage(await scanPage(...args))).scanDpi;

  it("is the scan's pixels per inch of the page", async () => {
    expect(await scanDpi('q 72 0 0 72 0 0 cm /Im0 Do Q', [[200, 200]])).toBeCloseTo(200);
  });

  it('is the same when the scan is drawn turned a quarter', async () => {
    expect(await scanDpi('q 0 72 -72 0 72 0 cm /Im0 Do Q', [[200, 200]])).toBeCloseTo(200);
  });

  it('is the finer axis of a scan stretched unevenly', async () => {
    expect(await scanDpi('q 72 0 0 72 0 0 cm /Im0 Do Q', [[204, 98]])).toBeCloseTo(204);
  });

  it('is the finer of a coarse background and a fine mask of its text, as compressed scans have', async () => {
    const content = 'q 72 0 0 72 0 0 cm /Im0 Do Q q 72 0 0 72 0 0 cm /Im1 Do Q';
    expect(
      await scanDpi(content, [
        [100, 100],
        [400, 400, { ImageMask: true }],
      ]),
    ).toBeCloseTo(400);
  });

  it('counts a large image covering a quarter of the page, not a small logo', async () => {
    expect(await scanDpi('q 36 0 0 36 0 0 cm /Im0 Do Q', [[100, 100]])).toBeCloseTo(200);
    expect(await scanDpi('q 18 0 0 18 0 0 cm /Im0 Do Q', [[600, 600]])).toBeNull();
  });

  it('is null on a page without images', async () => {
    expect(await scanDpi('', [])).toBeNull();
  });

  it('is per inch of the page as drawn, which /UserUnit enlarges', async () => {
    // 72 units of 2/72 inch each: the scan spans two inches.
    expect(await scanDpi('q 72 0 0 72 0 0 cm /Im0 Do Q', [[200, 200]], 2)).toBeCloseTo(100);
  });

  /** A grey image of `pixels` square, as an XObject in `doc`. */
  const greyImage = (doc: PDFDocument, pixels: number) =>
    doc.context.register(
      doc.context.stream(new Uint8Array(pixels * pixels).fill(128), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: pixels,
        Height: pixels,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      }),
    );

  it('follows a form that scales the scan, as "fit to page" printing does', async () => {
    // 400 pixels over two inches of the form, which is drawn at half size: one inch of the page.
    const page = await pdfjsPage(async (doc) => {
      const { context } = doc;
      const form = context.stream('q 144 0 0 144 0 0 cm /Im0 Do Q', {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 144, 144],
        Matrix: [0.5, 0, 0, 0.5, 0, 0],
        Resources: { XObject: { Im0: greyImage(doc, 400) } },
      });
      const pdfPage = doc.addPage([72, 72]);
      pdfPage.node.set(PDFName.of('Contents'), context.register(context.stream('/F0 Do')));
      pdfPage.node.set(PDFName.of('Resources'), context.obj({ XObject: { F0: context.register(form) } }));
    });
    const content = await analysePage(page);
    expect(content.scanDpi).toBeCloseTo(400);
    expect(content.imageCoverage).toBeCloseTo(1);
  });

  it("follows an annotation's appearance stretched over its rectangle", async () => {
    // A 200 pixel image across a 100-unit appearance, fitted to the one-inch page.
    const page = await pdfjsPage(async (doc) => {
      const { context } = doc;
      const appearance = context.stream('q 100 0 0 100 0 0 cm /Im0 Do Q', {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 100, 100],
        Resources: { XObject: { Im0: greyImage(doc, 200) } },
      });
      const stamp = context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 72, 72], F: 4 });
      stamp.set(PDFName.of('AP'), context.obj({ N: context.register(appearance) }));
      doc.addPage([72, 72]).node.set(PDFName.of('Annots'), context.obj([context.register(stamp)]));
    });
    expect((await analysePage(page)).scanDpi).toBeCloseTo(200);
  });

  it.each([
    ['a page of real text, where the image is a photo', true, null],
    ['the same image on a page without text, where it is the scan', false, 100],
  ])('is %s', async (_, withText, dpi) => {
    // A 100 dpi image five inches square: a third of a letter page.
    const page = await pdfjsPage(async (doc) => {
      const pdfPage = doc.addPage([612, 792]);
      const name = pdfPage.node.newXObject('Im', greyImage(doc, 500));
      pdfPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(360, 0, 0, 360, 126, 60),
        drawObject(name),
        popGraphicsState(),
      );
      if (withText) {
        const font = await doc.embedFont(StandardFonts.Helvetica);
        pdfPage.drawText(FIELD_VALUE, { x: 50, y: 700, size: 10, font });
      }
    });
    const scan = (await analysePage(page)).scanDpi;
    if (dpi === null) expect(scan).toBeNull();
    else expect(scan).toBeCloseTo(dpi);
  });
});

describe('repeatsVisibleText (ADR 29)', () => {
  const REPORT =
    'Quarterly report for the board, prepared by the finance team in March. Revenue grew in every region.';
  /** A page showing `text` over an image that covers all of it. */
  const shown = (text: string): PageContent => ({
    visibleGlyphs: text.replace(/\s/g, '').length,
    visibleText: text.replace(/\s/g, ''),
    imageCoverage: 1,
    scanDpi: 300,
  });

  it('is a repeat when OCR read the visible text again, small misreadings included', () => {
    const misread = REPORT.replace('board', 'b0ard').replace('finance', 'tinance').replace('March', 'Mareh');
    expect(repeatsVisibleText(shown(REPORT), misread)).toBe(true);
  });

  it('ignores case, spacing and ligatures', () => {
    const ligatures = REPORT.replace('finance', '\ufb01nance');
    expect(repeatsVisibleText(shown(ligatures), REPORT.toUpperCase().replace(/ /g, '  '))).toBe(true);
  });

  it('takes Arabic and English punctuation as the same (ADR 81)', () => {
    const words = '\u0646\u0639\u0645, \u0644\u0627; '.repeat(12);
    const corrected = words.replace(/,/g, '\u060C').replace(/;/g, '\u061B');
    expect(repeatsVisibleText(shown(words), corrected)).toBe(true);
    expect(repeatsVisibleText(shown(corrected), words)).toBe(true);
  });

  it('is not a repeat when the image shows more than a fifth of the text read', () => {
    const table = 'Region North 1204 South 988 East 1501 West 1311 Total 5004';
    expect(repeatsVisibleText(shown(REPORT), `${REPORT} ${table}`)).toBe(false);
  });

  it('is not a repeat for a scan with a line of real text on it (a download stamp)', () => {
    const stamp = 'This content downloaded from 192.0.2.1 on Tue, 01 Dec 2026, all use subject to terms';
    const scan =
      'Chapter One. It was a bright cold day in April, and the clocks were striking thirteen. '.repeat(8);
    expect(repeatsVisibleText(shown(stamp), `${scan} ${stamp}`)).toBe(false);
  });

  it('is not a repeat when OCR read nothing, or the page shows too little text to tell', () => {
    expect(repeatsVisibleText(shown(REPORT), '  ')).toBe(false);
    const short = 'Page 3 of 12';
    expect(short.replace(/\s/g, '').length).toBeLessThan(MIN_VISIBLE_GLYPHS);
    expect(repeatsVisibleText(shown(short), short)).toBe(false);
  });
});
