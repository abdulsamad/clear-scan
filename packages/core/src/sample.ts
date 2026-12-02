import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  PDFObjectCopier,
  PDFPage,
  type PDFPageLeaf,
  PDFStream,
} from 'pdf-lib';
import { saveDocument } from './compact';
import { encryptionOf, setEncryption } from './encryption';
import { decodeStream } from './strip/page';
import { concat } from './strip/tokenizer';

const ANNOTS = PDFName.of('Annots');
const CONTENTS = PDFName.of('Contents');
const RESOURCES = PDFName.of('Resources');
const SUBTYPE = PDFName.of('Subtype');
const XOBJECT = PDFName.of('XObject');
const OC_PROPERTIES = PDFName.of('OCProperties');

/**
 * A new PDF holding only the given pages (0-based indices into `pages`, the document's pages from
 * `pageList`, in the order given), so OCR can be tried on a few pages through the unchanged
 * pipeline. Pages look exactly as they do in the source, old text layer included; what is left out
 * is only what they can't show: images that only other pages draw, and annotation links to other
 * pages. The source document is not modified.
 */
export async function extractPages(
  source: PDFDocument,
  pages: readonly PDFPage[],
  indices: readonly number[],
): Promise<Uint8Array> {
  const count = pages.length;
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= count)
      throw new RangeError(`Page index ${index} is outside this ${count}-page PDF`);
  }
  const sample = await PDFDocument.create({ updateMetadata: false });
  // As pdf-lib's copyPages does, but each page is first narrowed to what it shows.
  const copier = PDFObjectCopier.for(source.context, sample.context);
  for (const index of indices) {
    const page = copier.copy(forSample(source, (pages[index] as PDFPage).node));
    registerAnnotations(sample, page);
    sample.addPage(PDFPage.of(page, sample.context.register(page), sample));
  }
  // Layers (optional content) are switched on or off for the whole document: keep that, or content
  // hidden in the original would show in the sample.
  const layers = source.catalog.get(OC_PROPERTIES);
  if (layers) sample.catalog.set(OC_PROPERTIES, copier.copy(layers));
  // A protected file's sample is protected the same way (ADR 35): the same /Encrypt dictionary and file
  // ID, so the same key, which the pipeline opens it with and saves its result with.
  const encryption = encryptionOf(source);
  if (encryption) {
    const { Encrypt, ID } = source.context.trailerInfo;
    sample.context.trailerInfo.Encrypt = copier.copy(Encrypt as PDFObject);
    if (ID) sample.context.trailerInfo.ID = copier.copy(ID);
    setEncryption(sample, encryption);
  }
  // Never downloaded: these bytes go straight back into the pipeline, so compressing them is wasted
  // work. What the user gets is saved by `saveCompact`.
  return saveDocument(sample, { useObjectStreams: false });
}

/** An unregistered clone of the page for copying, or the page itself when nothing needs narrowing. */
function forSample(doc: PDFDocument, page: PDFPageLeaf): PDFPageLeaf {
  let resources: PDFDict | null = null;
  try {
    resources = drawnXObjectsOnly(doc, page);
  } catch {
    // Narrowing only keeps the sample small; a stream it can't read just means copying it whole.
  }
  const annotations = withoutPageLinks(doc, page);
  if (!resources && !annotations) return page;
  const clone = page.clone(doc.context);
  if (resources) clone.set(RESOURCES, resources);
  if (annotations) clone.set(ANNOTS, annotations);
  return clone;
}

/**
 * Many files give every page one shared resource dictionary listing every image in the file. Copied
 * as is, a three-page sample would carry them all. Returns the page's resources with only the
 * XObjects its content draws - or null (copy them whole) whenever that can't be told for certain.
 */
function drawnXObjectsOnly(doc: PDFDocument, page: PDFPageLeaf): PDFDict | null {
  const resources = page.Resources();
  const xobjects = resources && doc.context.lookup(resources.get(XOBJECT));
  if (!resources || !(xobjects instanceof PDFDict)) return null;
  if (drawsWithPageResourcesElsewhere(doc, resources)) return null;
  const content = pageContent(doc, page);
  const drawn = content && drawnNames(content);
  if (!drawn) return null;

  const kept = doc.context.obj({});
  const matched = new Set<string>();
  for (const [key, value] of xobjects.entries()) {
    const name = key.decodeText();
    if (!drawn.has(name)) continue;
    // A form without resources of its own draws with the page's, so every entry may be in use.
    if (isForm(doc, value) && !hasOwnResources(doc, value)) return null;
    kept.set(key, value);
    matched.add(name);
  }
  // A drawn name missing from the dictionary means the scan went wrong somewhere: keep everything.
  if (matched.size !== drawn.size) return null;
  if (kept.entries().length === xobjects.entries().length) return null;
  const narrowed = resources.clone(doc.context);
  narrowed.set(XOBJECT, kept);
  return narrowed;
}

/**
 * Whether anything other than the page's own content can draw an XObject from the page's resources.
 * In pdf.js (and other renderers) these fall back to, or merge with, the page's resources: tiling
 * patterns, Type 3 font glyphs without resources of their own, and soft-mask groups without them.
 */
function drawsWithPageResourcesElsewhere(doc: PDFDocument, resources: PDFDict): boolean {
  const entries = (key: string) => {
    const dict = doc.context.lookup(resources.get(PDFName.of(key)));
    return dict instanceof PDFDict ? dict.entries().map(([, value]) => doc.context.lookup(value)) : [];
  };
  if (entries('Pattern').length) return true;
  for (const font of entries('Font')) {
    const dict = font instanceof PDFDict ? font : null;
    if (dict?.get(SUBTYPE)?.toString() === '/Type3' && !hasOwnResources(doc, dict)) return true;
  }
  for (const state of entries('ExtGState')) {
    const mask = state instanceof PDFDict ? doc.context.lookup(state.get(PDFName.of('SMask'))) : null;
    if (!(mask instanceof PDFDict)) continue; // absent or /None
    const group = mask.get(PDFName.of('G'));
    if (!group || !hasOwnResources(doc, group)) return true;
  }
  return false;
}

function isForm(doc: PDFDocument, value: PDFObject): boolean {
  const target = doc.context.lookup(value);
  return target instanceof PDFStream && target.dict.get(SUBTYPE)?.toString() === '/Form';
}

function hasOwnResources(doc: PDFDocument, value: PDFObject): boolean {
  const target = doc.context.lookup(value);
  const dict = target instanceof PDFStream ? target.dict : target instanceof PDFDict ? target : null;
  return doc.context.lookup(dict?.get(RESOURCES)) instanceof PDFDict;
}

/**
 * The page's annotations without links and other references to pages: copied as they are, a link in
 * a table of contents (or an annotation's /P back to its page) brings whole other pages, with all
 * their images, into the sample. Links and popups draw nothing when a page is rendered or printed.
 * Returns null when there is nothing to leave out.
 */
function withoutPageLinks(doc: PDFDocument, page: PDFPageLeaf): PDFArray | null {
  const annots = doc.context.lookup(page.get(ANNOTS));
  if (!(annots instanceof PDFArray)) return null;
  const kept = doc.context.obj([]);
  let changed = false;
  for (const entry of annots.asArray()) {
    const annot = doc.context.lookup(entry);
    if (!(annot instanceof PDFDict)) continue;
    const subtype = annot.get(SUBTYPE)?.toString();
    if (subtype === '/Link' || subtype === '/Popup') {
      changed = true;
      continue;
    }
    const clone = annot.clone(doc.context);
    for (const key of ['P', 'Popup', 'IRT']) clone.delete(PDFName.of(key));
    changed ||= clone.entries().length !== annot.entries().length;
    kept.push(clone);
  }
  return changed ? kept : null;
}

/** Annotations must be indirect objects; those cloned by withoutPageLinks were copied inline. */
function registerAnnotations(doc: PDFDocument, page: PDFPageLeaf): void {
  const annots = page.get(ANNOTS);
  if (!(annots instanceof PDFArray)) return;
  for (let i = 0; i < annots.size(); i++) {
    const annot = annots.get(i);
    if (annot instanceof PDFDict) annots.set(i, doc.context.register(annot));
  }
}

/** The page's content, or null when a stream cannot be read reliably. */
function pageContent(doc: PDFDocument, page: PDFPageLeaf): Uint8Array | null {
  const contents = doc.context.lookup(page.get(CONTENTS));
  const streams: unknown[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)));
  } else if (contents) {
    streams.push(contents);
  }
  const decoded = streams.map(decodeStream);
  return decoded.every((d) => d !== null) ? concat(decoded as Uint8Array[], 10) : null;
}

// PDF whitespace (NUL, tab, line feed, form feed, carriage return, space) - not JavaScript's \s.
const WS = '\\0\\t\\n\\f\\r ';
// `Do` as an operator (not part of a name or a longer word), and a name operand right before one.
const DO_OPERATOR = new RegExp(`(?:^|[${WS}\\])>])Do(?=[${WS}/[(<%]|$)`, 'g');
const NAME_THEN_DO = new RegExp(`/([^${WS}/[\\]()<>{}%]+)[${WS}]+Do(?=[${WS}/[(<%]|$)`, 'g');

/**
 * The XObject names a content stream draws, or null if unsure. Conservative by design: a `Do` that
 * doesn't directly follow a name (a comment between them, a binary inline image that happens to
 * contain the bytes) makes the counts differ, and then nothing is removed. Names inside strings only
 * ever add names, which keeps more than needed, never less.
 */
export function drawnNames(content: Uint8Array): Set<string> | null {
  let text = '';
  for (let i = 0; i < content.length; i += 8192)
    text += String.fromCharCode(...content.subarray(i, i + 8192)); // bytes as Latin-1, one char each
  const operators = text.match(DO_OPERATOR)?.length ?? 0;
  const names = [...text.matchAll(NAME_THEN_DO)].map((match) =>
    (match[1] ?? '').replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    ),
  );
  return names.length === operators ? new Set(names) : null;
}
