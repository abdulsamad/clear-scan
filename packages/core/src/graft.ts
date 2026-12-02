import {
  concatTransformationMatrix,
  drawObject,
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  PDFNumber,
  type PDFObject,
  type PDFPage,
  type PDFPageLeaf,
  type PDFRef,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import { inheritedEntry } from './pages';
import { cleanPage, type FormMemo } from './strip/page';

const CONTENTS = PDFName.of('Contents');
const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');
const MEDIA_BOX = PDFName.of('MediaBox');
const CROP_BOX = PDFName.of('CropBox');
const ROTATE = PDFName.of('Rotate');

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Corners = [number, number, number, number];

/** What pdf.js assumes for a page without a usable /MediaBox: US Letter. */
const LETTER: Box = { x: 0, y: 0, width: 612, height: 792 };

/**
 * The page as pdf.js renders it, so as Tesseract reads it: the area of user space the image shows
 * (`view`) and the page's /Rotate. The layer must cover exactly that area, so this follows pdf.js's
 * rules (`Page.view`, `mediaBox`, `cropBox` and `rotate` in pdf.js 6.5) rather than pdf-lib's
 * `getCropBox()`, which takes the boxes as written: it does not swap inverted corners, does not clip
 * the CropBox to the MediaBox, keeps zero-size boxes and throws when no /MediaBox is found.
 *
 * pdf.js reads each entry from the page or its nearest ancestor that has it (even if that value is
 * unusable). A box is usable when it is four numbers with a positive width and height once its
 * corners are put in order. No usable /MediaBox: Letter. No usable /CropBox: the MediaBox. A CropBox
 * that does not overlap the MediaBox with a positive area: the MediaBox. /Rotate that is not a multiple
 * of 90: 0.
 */
export function displayedPage(page: PDFPageLeaf): { view: Box; rotation: number } {
  const media = usableBox(page, MEDIA_BOX) ?? LETTER;
  const crop = usableBox(page, CROP_BOX) ?? media;
  const rotate = inherited(page, ROTATE);
  const angle = rotate instanceof PDFNumber ? rotate.asNumber() : 0;
  return { view: intersect(crop, media) ?? media, rotation: angle % 90 === 0 ? angle : 0 };
}

/** The value of an inheritable page entry, from the page or its nearest ancestor that has it. */
const inherited = (page: PDFPageLeaf, key: PDFName): PDFObject | undefined =>
  page.context.lookup(inheritedEntry(page, key));

/** An inheritable box entry, if pdf.js can use it: corners in order, positive width and height. */
function usableBox(page: PDFPageLeaf, key: PDFName): Box | undefined {
  const value = inherited(page, key);
  if (!(value instanceof PDFArray) || value.size() !== 4) return undefined;
  const items = value.asArray().map((item) => page.context.lookup(item));
  if (!items.every((item) => item instanceof PDFNumber)) return undefined;
  const [x1, y1, x2, y2] = items.map((item) => item.asNumber()) as Corners;
  return positive(Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2));
}

function intersect(a: Box, b: Box): Box | undefined {
  return positive(
    Math.max(a.x, b.x),
    Math.max(a.y, b.y),
    Math.min(a.x + a.width, b.x + b.width),
    Math.min(a.y + a.height, b.y + b.height),
  );
}

function positive(left: number, bottom: number, right: number, top: number): Box | undefined {
  return right > left && top > bottom
    ? { x: left, y: bottom, width: right - left, height: top - bottom }
    : undefined;
}

export interface Placement extends Box {
  /** Counter-clockwise rotation in degrees applied around (x, y). */
  rotate: number;
}

const QUARTER_TURNS: readonly [number, number][] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * The cosine and sine of `angle` degrees, exact for quarter turns: Math.cos(Math.PI / 2) is 6e-17,
 * not 0, and pdf.js only reads text as running straight across or down when the matrix says exactly
 * that (see graftLayer).
 */
function cosSin(angle: number): [number, number] {
  if (angle % 90 === 0) return QUARTER_TURNS[(((angle / 90) % 4) + 4) % 4] as [number, number];
  const rad = (angle * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

/** Point (x, y) turned `angle` degrees counter-clockwise around the origin. */
function turn(angle: number, x: number, y: number): [number, number] {
  const [cos, sin] = cosSin(angle);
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
  // The layer is drawn mapping a layer point q to (x, y) + R(rotate) q. Turning q around the layer's centre c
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
 * read from a copy of the page turned `rotation` degrees clockwise (ADR 7), then straightened by
 * `skew` degrees (0: read as is). `page` is from `pageList`, never looked up by number in pdf-lib
 * (see pages.ts). Returns the layer's Form XObject, so identical fonts across layers can be shared
 * afterwards.
 */
export async function graftLayer(
  doc: PDFDocument,
  page: PDFPage,
  layerPdf: Uint8Array,
  skew: number,
  rotation: number,
  forms: FormMemo,
): Promise<PDFRef> {
  // Own first: cleaning repoints this page's /XObject entries at cleaned copies of its forms, and
  // nothing done to this page may reach a page it shares objects with (a page kept as is above all).
  ownXObjects(doc, page.node);
  ownContents(page.node);
  const displayed = displayedPage(page.node);
  cleanPage(doc, page.node, forms, displayed.view);
  const [layer] = await doc.embedPdf(layerPdf);
  if (!layer) throw new Error('Text layer is empty');
  await layer.embed();
  // An image turned clockwise is what the page renders as with that much more /Rotate.
  const { x, y, width, height, rotate } = layerPlacement(displayed.view, displayed.rotation + rotation, skew);
  // Drawn as pdf-lib's drawPage would, but with exact quarter turns: drawPage writes /Rotate 90's turn
  // with a cosine of 6e-17, and pdf.js then reads the text as tilted. On tilted text pdf.js mistakes
  // the different horizontal stretch Tesseract gives each word (Tz) for a move to another line, so
  // Firefox and the review's compare dialog copied every word of a turned page onto a line of its own.
  const [cos, sin] = cosSin(rotate);
  const [sx, sy] = [width / layer.width, height / layer.height];
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(sx * cos, sx * sin, -sy * sin, sy * cos, x, y),
    drawObject(page.node.newXObject('EmbeddedPdfPage', layer.ref)),
    popGraphicsState(),
  );
  return layer.ref;
}

/**
 * Give the page its own /Resources and /XObject dictionaries before it is cleaned and its layer is
 * added. Many PDFs share these between pages (directly or inherited from /Pages). Cleaning points
 * the page's forms at cleaned copies, and pdf-lib adds the layer to whatever dictionaries the page
 * uses: in a shared dictionary, other pages (including pages kept as is) would draw the cleaned
 * forms, the layer would be listed on every page, and cleaning the next page would strip it as old
 * invisible text. Shallow copies: entries still point at the same images, fonts and forms, so the
 * page draws exactly as before.
 */
function ownXObjects(doc: PDFDocument, page: PDFPageLeaf): void {
  const resources = page.Resources()?.clone(doc.context) ?? doc.context.obj({});
  const xobjects = doc.context.lookup(resources.get(XOBJECT));
  resources.set(XOBJECT, xobjects instanceof PDFDict ? xobjects.clone(doc.context) : doc.context.obj({}));
  page.set(RESOURCES, resources);
}

/**
 * Give the page its own /Contents array. pdf-lib wraps the page's streams in q/Q and appends the
 * layer's drawing to that array in place, so an array shared with another page (pages with identical
 * content) would make that page draw this page's layer too. A shallow copy: the same streams.
 */
function ownContents(page: PDFPageLeaf): void {
  const contents = page.Contents();
  if (contents instanceof PDFArray) page.set(CONTENTS, contents.clone());
}
