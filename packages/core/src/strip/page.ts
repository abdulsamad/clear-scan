import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFPageLeaf,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { predictorOf, undoPredictor } from './predictor';
import { concat, stripInvisibleText } from './tokenizer';

/** A Form XObject as cleaned pages should draw it. */
export interface CleanedForm {
  /** The cleaned copy, or the original form when it had nothing to remove. */
  ref: PDFRef;
  /** No /Resources of its own and text still shown: the form may use the page's fonts. */
  borrowsPageResources: boolean;
}

/**
 * Per-document memory of Form XObjects already cleaned, keyed by `formKey`. Forms are often shared by
 * many pages: every cleaned page that draws one reuses the same cleaned copy, so the output holds one
 * copy, not one per page.
 */
export type FormMemo = Map<string, CleanedForm>;

const FONT = PDFName.of('Font');
const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');

/**
 * Removes the old invisible OCR text from a page's content streams and from the Form XObjects it
 * draws, then drops font resources nothing uses any more. Visible content is never touched.
 *
 * Only this page changes. Objects it may share with other pages (content streams, forms and their
 * resources) are never edited in place: a cleaned form is a new copy that only this page's /XObject
 * entries point at, so a page kept as is still draws the original (AGENTS.md invariant 7). The page
 * must own its /Resources and /XObject dictionaries (`graftLayer` gives it its own copies first),
 * because those entries are repointed in place. Originals that no page draws any more are dropped
 * before saving (`removeUnreachableObjects`).
 */
export function cleanPage(doc: PDFDocument, page: PDFPageLeaf, forms: FormMemo): void {
  const contents = doc.context.lookup(page.get(PDFName.of('Contents')));
  const streams: unknown[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)));
  } else if (contents) {
    streams.push(contents);
  }
  let pageTextRemains = false;
  const decoded = streams.map(decodeStream);
  if (decoded.some((d) => !d)) {
    pageTextRemains = true; // a stream we cannot read reliably: leave the page's content alone
  } else if (decoded.length) {
    const result = stripInvisibleText(
      concat(decoded as Uint8Array[], 10),
      0,
      drawsForm(doc, page.Resources()),
    );
    pageTextRemains = result.textRemains;
    if (result.bytes) {
      page.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(result.bytes)));
    }
  }

  const resources = page.Resources();
  let formBorrowsResources = false;
  const xobjects = resources && doc.context.lookup(resources.get(PDFName.of('XObject')));
  if (xobjects instanceof PDFDict) {
    for (const [name, ref] of xobjects.entries()) {
      // XObjects are streams, so always indirect: anything else is not a form to clean.
      if (!(ref instanceof PDFRef)) continue;
      const key = formKey(ref);
      let cleaned = forms.get(key);
      if (!cleaned) {
        cleaned = cleanForm(doc, ref);
        forms.set(key, cleaned);
      }
      if (cleaned.ref !== ref) xobjects.set(name, cleaned.ref);
      formBorrowsResources ||= cleaned.borrowsPageResources;
    }
  }

  // No text left on the page, and no form that might borrow the page's fonts: the old OCR fonts
  // are dead weight. Give the page its own resource dictionary (it may be shared) without them.
  if (resources && !pageTextRemains && !formBorrowsResources && resources.has(FONT)) {
    page.set(RESOURCES, withoutFonts(doc, resources));
  }
}

/**
 * The memo key of a form: one cleaned copy per original form. If a form ever has to be cleaned
 * differently depending on how it is drawn (the graphics state at its `Do`), that state belongs in
 * the key too.
 */
function formKey(ref: PDFRef): string {
  return ref.toString();
}

/**
 * Cleans a Form XObject copy-on-write. The original is never changed, since pages kept as is (or
 * anything else) may draw it too. Returns the cleaned copy, or the original if nothing was removed.
 */
function cleanForm(doc: PDFDocument, ref: PDFRef): CleanedForm {
  const xobject = doc.context.lookup(ref);
  if (!(xobject instanceof PDFRawStream) || xobject.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') {
    return { ref, borrowsPageResources: false };
  }
  const ownResources = doc.context.lookup(xobject.dict.get(RESOURCES));
  const content = decodeStream(xobject);
  if (!content) return { ref, borrowsPageResources: !(ownResources instanceof PDFDict) };
  const result = stripInvisibleText(content, 0, drawsForm(doc, ownResources));
  const borrowsPageResources = !(ownResources instanceof PDFDict) && result.textRemains;
  if (!result.bytes) return { ref, borrowsPageResources };

  const replacement = doc.context.flateStream(result.bytes);
  for (const [k, v] of xobject.dict.entries()) {
    if (!['/Filter', '/DecodeParms', '/Length'].includes(k.toString())) replacement.dict.set(k, v);
  }
  if (ownResources instanceof PDFDict && !result.textRemains && ownResources.has(FONT)) {
    replacement.dict.set(RESOURCES, withoutFonts(doc, ownResources));
  }
  return { ref: doc.context.register(replacement), borrowsPageResources };
}

/**
 * For the tokenizer: does `name Do` draw a form (which inherits the text state)? Only names known to
 * be images answer no.
 */
function drawsForm(doc: PDFDocument, resources: unknown): (name: string) => boolean {
  const images = new Set<string>();
  const xobjects = resources instanceof PDFDict ? doc.context.lookup(resources.get(XOBJECT)) : undefined;
  if (xobjects instanceof PDFDict) {
    for (const [name, ref] of xobjects.entries()) {
      const xobject = doc.context.lookup(ref);
      if (xobject instanceof PDFStream && xobject.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
        images.add(name.toString());
      }
    }
  }
  return (name) => !images.has(name);
}

function withoutFonts(doc: PDFDocument, resources: PDFDict): PDFDict {
  const copy = resources.clone(doc.context);
  copy.delete(FONT);
  return copy;
}

/** A stream's decoded bytes, or `null` when they cannot be read reliably (an unsupported predictor). */
export function decodeStream(stream: unknown): Uint8Array | null {
  if (stream instanceof PDFRawStream) {
    const predictor = predictorOf(stream.dict);
    if (predictor === null) return null;
    const decoded = decodePDFRawStream(stream).decode();
    return predictor ? undoPredictor(decoded, predictor) : decoded;
  }
  if (stream && typeof (stream as { getContents?: unknown }).getContents === 'function') {
    return (stream as { getContents(): Uint8Array }).getContents();
  }
  return new Uint8Array();
}
