import { PDFDocument, StandardFonts } from 'pdf-lib';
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

describe('repeatsVisibleText (ADR 29)', () => {
  const REPORT =
    'Quarterly report for the board, prepared by the finance team in March. Revenue grew in every region.';
  /** A page showing `text` over an image that covers all of it. */
  const shown = (text: string): PageContent => ({
    visibleGlyphs: text.replace(/\s/g, '').length,
    visibleText: text.replace(/\s/g, ''),
    imageCoverage: 1,
  });

  it('is a repeat when OCR read the visible text again, small misreadings included', () => {
    const misread = REPORT.replace('board', 'b0ard').replace('finance', 'tinance').replace('March', 'Mareh');
    expect(repeatsVisibleText(shown(REPORT), misread)).toBe(true);
  });

  it('ignores case, spacing and ligatures', () => {
    const ligatures = REPORT.replace('finance', '\ufb01nance');
    expect(repeatsVisibleText(shown(ligatures), REPORT.toUpperCase().replace(/ /g, '  '))).toBe(true);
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
