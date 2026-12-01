import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { analysePage } from '../src/classify';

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
    expect((await analysePage(page)).visibleGlyphs).toBe(FIELD_VALUE.replace(/\s/g, '').length);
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
