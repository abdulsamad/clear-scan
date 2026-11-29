import { degrees, PDFDict, type PDFDocument, PDFName, type PDFPageLeaf, type PDFRef } from 'pdf-lib';
import { cleanPage, type FormMemo } from './strip/page';

const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');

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

/** Point (x, y) turned `angle` degrees counter-clockwise around the origin. */
function turn(angle: number, x: number, y: number): [number, number] {
  const rad = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  return [x * cos - y * sin, x * sin + y * cos];
}

/**
 * Where to draw a text layer that was recognised from the page as displayed (i.e. after the
 * page's /Rotate was applied) so that it lines up in the page's unrotated user space.
 *
 * `skew` (degrees counter-clockwise) is the tilt Tesseract straightened before reading (ADR 6): it
 * built the layer against that straightened copy, so the layer is turned back by `skew` around its
 * centre, the point the copy was rotated around.
 */
export function layerPlacement(cropBox: Box, pageRotation: number, skew = 0): Placement {
  const upright = uprightPlacement(cropBox, pageRotation);
  if (!skew) return upright;
  // drawPage maps a layer point q to (x, y) + R(rotate) q. Turning q around the layer's centre c
  // first, q -> c + R(skew)(q - c), makes that (x, y) + R(rotate)(c - R(skew) c) + R(rotate + skew) q.
  const [cx, cy] = [upright.width / 2, upright.height / 2];
  const [tx, ty] = turn(skew, cx, cy);
  const [dx, dy] = turn(upright.rotate, cx - tx, cy - ty);
  return { ...upright, x: upright.x + dx, y: upright.y + dy, rotate: upright.rotate + skew };
}

function uprightPlacement(cropBox: Box, pageRotation: number): Placement {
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

/**
 * Replace a page's old hidden text with a new text-only layer (a one-page PDF from Tesseract),
 * read from a copy of the page straightened by `skew` degrees (0: read as is).
 * Returns the layer's Form XObject, so identical fonts across layers can be shared afterwards.
 */
export async function graftLayer(
  doc: PDFDocument,
  pageIndex: number,
  layerPdf: Uint8Array,
  skew: number,
  forms: FormMemo,
): Promise<PDFRef> {
  const page = doc.getPage(pageIndex);
  cleanPage(doc, page.node, forms);
  const [layer] = await doc.embedPdf(layerPdf);
  if (!layer) throw new Error(`Text layer for page ${pageIndex + 1} is empty`);
  await layer.embed();
  ownXObjects(doc, page.node);
  const { rotate, ...box } = layerPlacement(page.getCropBox(), page.getRotation().angle, skew);
  page.drawPage(layer, { ...box, rotate: degrees(rotate) });
  return layer.ref;
}

/**
 * Give the page its own /Resources and /XObject dictionaries before its layer is added. pdf-lib adds
 * the layer to whatever dictionaries the page uses, and many PDFs share one between pages (directly
 * or inherited from /Pages): the layer would be listed on every page, and cleaning the next page
 * would strip it as old invisible text. Shallow copies: entries still point at the same images,
 * fonts and forms, so the page draws exactly as before.
 */
function ownXObjects(doc: PDFDocument, page: PDFPageLeaf): void {
  const resources = page.Resources()?.clone(doc.context) ?? doc.context.obj({});
  const xobjects = doc.context.lookup(resources.get(XOBJECT));
  resources.set(XOBJECT, xobjects instanceof PDFDict ? xobjects.clone(doc.context) : doc.context.obj({}));
  page.set(RESOURCES, resources);
}
