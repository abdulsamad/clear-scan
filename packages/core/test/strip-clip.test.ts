import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { cleanPage, decodeStream, type FormMemo } from '../src/strip/page';
import { stripInvisibleText } from '../src/strip/tokenizer';

/** Strips `content`, whose font /T3 is a Type 3 font and every other one is not. */
const strip = (content: string) => {
  const isType3 = (font: string | undefined) => font === undefined || font === '/T3';
  const result = stripInvisibleText(new TextEncoder().encode(content), 0, undefined, isType3);
  return result.bytes ? new TextDecoder().decode(result.bytes) : content;
};

// Clip-only text (render mode 7) paints nothing; it only clips what is painted after it (ADR 34).
describe('clip-only text', () => {
  it('goes, with its text object, when nothing is painted through its clip', () => {
    const result = strip('q BT /F0 9 Tf 7 Tr 72 700 Td (OldClipText) Tj ET Q 0 0 1 rg 0 0 10 10 re f');
    expect(result).not.toContain('OldClipText');
    expect(result).not.toContain('BT');
    expect(result).toContain('0 0 10 10 re f'); // painted after the clip ended at Q
  });

  it('goes at the end of the stream when no Q ends the clip', () => {
    expect(strip('0 0 10 10 re f BT /F0 9 Tf 7 Tr (OldClipText) Tj ET')).not.toContain('OldClipText');
  });

  it.each([
    ['a fill', 'q BT 7 Tr (Mask) Tj ET 0 0 612 792 re f Q'],
    ['an image or form', 'q BT 7 Tr (Mask) Tj ET /Im0 Do Q'],
    ['a shading', 'q BT 7 Tr (Mask) Tj ET /Sh0 sh Q'],
    ['visible text', 'q BT 7 Tr (Mask) Tj ET BT 0 Tr (Visible) Tj ET Q'],
    ['a fill inside a nested q', 'q BT 7 Tr (Mask) Tj ET q 0 0 10 10 re f Q Q'],
    ['a fill and no Q at all', 'BT 7 Tr (Mask) Tj ET 0 0 10 10 re f'],
  ])('stays when %s is painted through its clip', (_, content) => {
    expect(strip(content)).toContain('(Mask) Tj');
  });

  it('keeps text that fills and clips (modes 4 to 6), which is visible', () => {
    expect(strip('q BT 4 Tr (Shown) Tj ET Q')).toContain('(Shown) Tj');
  });

  it('keeps clip-only text in a Type 3 font, whose glyphs pdf.js paints', () => {
    expect(strip('q BT /T3 9 Tf 7 Tr (Shown) Tj ET Q')).toContain('(Shown) Tj');
    // ... and what it paints counts as painted through another clip-only text's clip.
    expect(strip('q BT /F0 9 Tf 7 Tr (Mask) Tj ET BT /T3 9 Tf 7 Tr (Shown) Tj ET Q')).toContain('(Mask) Tj');
  });

  it('takes the font selected before a q, which the q keeps', () => {
    expect(strip('/F0 9 Tf q BT 7 Tr (OldClipText) Tj ET Q')).not.toContain('OldClipText');
  });

  it('keeps clip-only text in a font it cannot tell, or that the stream does not select', () => {
    expect(strip('q BT 7 Tr (Inherited) Tj ET Q')).toContain('(Inherited) Tj');
    const unknown = stripInvisibleText(new TextEncoder().encode('q BT /F9 9 Tf 7 Tr (Unknown) Tj ET Q'));
    expect(unknown.bytes).toBeNull(); // the default: any font may be a Type 3 font
  });
});

describe('cleanPage and clip-only text (ADR 34)', () => {
  it("tells a Type 3 font from the page's fonts", async () => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const page = doc.addPage([612, 792]);
    const content = 'q BT /F0 9 Tf 7 Tr (OldClipText) Tj ET Q q BT /T3 9 Tf 7 Tr (Type3Text) Tj ET Q';
    page.node.set(PDFName.of('Contents'), context.register(context.stream(content)));
    const font = (subtype: string) => context.register(context.obj({ Type: 'Font', Subtype: subtype }));
    page.node.set(
      PDFName.of('Resources'),
      context.obj({ Font: { F0: font('TrueType'), T3: font('Type3') } }),
    );
    cleanPage(doc, page.node, new Map() as FormMemo);
    const cleaned = new TextDecoder().decode(
      decodeStream(context.lookup(page.node.get(PDFName.of('Contents')))) ?? undefined,
    );
    expect(cleaned).not.toContain('OldClipText');
    expect(cleaned).toContain('(Type3Text) Tj');
  });
});
