import { degrees, type PDFDocument } from 'pdf-lib';
import { stripInvisibleText } from './strip/page';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Placement extends Box {
  /** Counter-clockwise rotation in degrees applied around (x, y). */
  rotate: number;
}

/**
 * Where to draw a text layer that was recognised from the page as displayed (i.e. after the
 * page's /Rotate was applied) so that it lines up in the page's unrotated user space.
 */
export function layerPlacement(cropBox: Box, pageRotation: number): Placement {
  const { x, y, width: w, height: h } = cropBox;
  switch (((pageRotation % 360) + 360) % 360) {
    case 90:
      return { x: x + w, y, width: h, height: w, rotate: 90 };
    case 180:
      return { x: x + w, y: y + h, width: w, height: h, rotate: 180 };
    case 270:
      return { x, y: y + h, width: h, height: w, rotate: 270 };
    default:
      return { x, y, width: w, height: h, rotate: 0 };
  }
}

/** Replace a page's old hidden text with a new text-only layer (a one-page PDF from Tesseract). */
export async function graftLayer(
  doc: PDFDocument,
  pageIndex: number,
  layerPdf: Uint8Array,
  seenForms: Set<string>,
): Promise<void> {
  const page = doc.getPage(pageIndex);
  stripInvisibleText(doc, page.node, seenForms);
  const [layer] = await doc.embedPdf(layerPdf);
  if (!layer) throw new Error(`Text layer for page ${pageIndex + 1} is empty`);
  const { rotate, ...box } = layerPlacement(page.getCropBox(), page.getRotation().angle);
  page.drawPage(layer, { ...box, rotate: degrees(rotate) });
}
