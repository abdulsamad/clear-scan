import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  type PDFObject,
  type PDFPageLeaf,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';
import { yieldToMain } from '../render';
import { predictorOf, undoPredictor } from './predictor';
import { concat, type Covers, type Matrix, type StripResult, stripInvisibleText } from './tokenizer';

/** An area of a page in user space (the area pdf.js renders: `displayedPage(...).view` in graft.ts). */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

const AP = PDFName.of('AP');
const FONT = PDFName.of('Font');
const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');
const INVISIBLE = 3;
/**
 * Most draws (`Do`) followed, in all, while finding which forms the OCR'd pages draw and where else
 * they are drawn. Far above real documents; a crafted file that needs more gets no stripping of text
 * hidden by an inherited render mode, and is otherwise cleaned as usual.
 */
export const DRAW_WALK_LIMIT = 200_000;

/** What one assembly knows about the document's forms (`prepareForms`). */
interface FormAnalysis {
  /** Forms whose text in the render mode they inherit is invisible wherever they are drawn. */
  invisible: Set<string>;
  /** By memo key and starting render mode: each form stripped at most once per state. `null`: unreadable. */
  results: Map<string, Map<number, StripResult | null>>;
  /**
   * Annotations that a page kept as is shows too: their appearances are left alone. `null` when not
   * known (`prepareForms` did not run): then no annotation is cleaned.
   */
  keptAnnotations: Set<PDFDict> | null;
}

const analyses = new WeakMap<FormMemo, FormAnalysis>();

/**
 * Removes the old invisible OCR text from a page's content streams and from the Form XObjects it
 * draws, then drops font resources nothing uses any more. Visible content is never touched.
 *
 * Only this page changes. Objects it may share with other pages (content streams, forms and their
 * resources) are never edited in place: a cleaned form is a new copy that only this page's /XObject
 * entries point at, so a page kept as is still draws the original (AGENTS.md invariant 7). The page
 * must own its /Resources and /XObject dictionaries (`graftLayer` gives it its own copies first),
 * because those entries are repointed in place. Originals that no page draws any more are dropped
 * before saving (`removeUnreachableObjects`). Text a form shows in an inherited invisible render mode
 * is only stripped when `prepareForms` ran for this memo before any page was changed. Given the area
 * the page shows (`view`), visible text the page's content draws under an opaque image covering all
 * of it goes too (ADR 33).
 */
export function cleanPage(doc: PDFDocument, page: PDFPageLeaf, forms: FormMemo, view?: Area): void {
  // Text hidden by an inherited render mode is stripped only as `prepareForms` found it safe to.
  let analysis = analyses.get(forms);
  if (!analysis) {
    analysis = { invisible: new Set(), results: new Map(), keptAnnotations: null };
    analyses.set(forms, analysis);
  }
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
      type3Font(doc, page.Resources()),
      view && coveringImage(doc, page.Resources(), view),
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
      const cleaned = cleanedForm(doc, ref, forms, analysis);
      if (cleaned.ref !== ref) xobjects.set(name, cleaned.ref);
      formBorrowsResources ||= cleaned.borrowsPageResources;
    }
  }
  cleanAnnotations(doc, page, forms, analysis);

  // No text left on the page, and no form that might borrow the page's fonts: the old OCR fonts
  // are dead weight. Give the page its own resource dictionary (it may be shared) without them.
  if (resources && !pageTextRemains && !formBorrowsResources && resources.has(FONT)) {
    page.set(RESOURCES, withoutFonts(doc, resources));
  }
}

/** The form at `ref` as cleaned pages draw it, cleaned now if no page needed it before. */
function cleanedForm(doc: PDFDocument, ref: PDFRef, forms: FormMemo, analysis: FormAnalysis): CleanedForm {
  let cleaned = forms.get(formKey(ref));
  if (!cleaned) {
    cleaned = cleanForm(doc, ref, forms, analysis);
    forms.set(formKey(ref), cleaned);
  }
  return cleaned;
}

/**
 * Removes old invisible text from the appearances of the page's annotations (ADR 32): each appearance
 * stream (normal, rollover and down, and each of their states) is cleaned like a Form XObject, copy-on-
 * write through the same memo, and the annotation's /AP is replaced by a copy pointing at the cleaned
 * streams. An annotation that a page kept as is shows too is left alone, and so is every annotation
 * when that isn't known. An appearance without /Subtype /Form is left as it is.
 */
function cleanAnnotations(
  doc: PDFDocument,
  page: PDFPageLeaf,
  forms: FormMemo,
  analysis: FormAnalysis,
): void {
  const kept = analysis.keptAnnotations;
  if (!kept) return;
  const cleaned = (ref: PDFObject | undefined) =>
    ref instanceof PDFRef && isForm(doc.context.lookup(ref))
      ? cleanedForm(doc, ref, forms, analysis).ref
      : ref;
  for (const entry of annotationsOf(doc, page)) {
    const annotation = doc.context.lookup(entry);
    if (!(annotation instanceof PDFDict) || kept.has(annotation)) continue;
    const ap = doc.context.lookup(annotation.get(AP));
    if (!(ap instanceof PDFDict)) continue;
    const copy = ap.clone(doc.context);
    let changed = false;
    for (const [key, value] of ap.entries()) {
      const states = doc.context.lookup(value);
      if (states instanceof PDFDict && !(value instanceof PDFRef && isForm(states))) {
        // An appearance per state (a checkbox's /On and /Off): a copy of the state dictionary.
        const statesCopy = states.clone(doc.context);
        let statesChanged = false;
        for (const [state, ref] of states.entries()) {
          const to = cleaned(ref);
          if (to !== ref && to) {
            statesCopy.set(state, to);
            statesChanged = true;
          }
        }
        if (statesChanged) {
          copy.set(key, statesCopy);
          changed = true;
        }
        continue;
      }
      const to = cleaned(value);
      if (to !== value && to) {
        copy.set(key, to);
        changed = true;
      }
    }
    if (changed) annotation.set(AP, copy);
  }
}

/**
 * The memo key of a form: one cleaned copy per original form. If a form ever has to be cleaned
 * differently depending on how it is drawn (the graphics state at its `Do`), that state belongs in
 * the key too. Today one cleaning fits every use (see `formsInvisibleInEveryUse`).
 */
function formKey(ref: PDFRef): string {
  return ref.toString();
}

/** A form being cleaned, with the forms it draws through its own resources. */
interface FormNode {
  ref: PDFRef;
  form: PDFRawStream;
  resources: PDFDict | undefined;
  xobjects: PDFDict | undefined;
  children: [PDFName, PDFRef][];
  result: StripResult | null;
  borrowsPageResources: boolean;
  /** Where the cleaned copy goes, once it is known that the form changes. */
  copy?: PDFRef;
}

/**
 * Cleans a Form XObject, and every form nested in it, copy-on-write. Originals are never changed,
 * since pages kept as is (or anything else) may draw them too. A form changes when its own content
 * loses text or when a form it draws changes; its copy then gets its own /Resources and /XObject
 * dictionaries pointing at the nested copies. Copies are allocated before they are filled in, so
 * forms that draw each other (a cycle) point at each other's copies. Iterative throughout: neither
 * cycles nor very deep nesting can hang or overflow the stack. Every form handled goes into the memo;
 * returns the entry for `ref`.
 */
function cleanForm(doc: PDFDocument, ref: PDFRef, forms: FormMemo, analysis: FormAnalysis): CleanedForm {
  const nodes = new Map<string, FormNode>();
  const pending = [ref];
  while (pending.length) {
    const next = pending.pop() as PDFRef;
    const key = formKey(next);
    if (forms.has(key) || nodes.has(key)) continue;
    const form = doc.context.lookup(next);
    if (!isForm(form)) {
      forms.set(key, { ref: next, borrowsPageResources: false });
      continue;
    }
    const resources = resourcesOf(doc, form);
    const xobjects = resources && doc.context.lookup(resources.get(XOBJECT));
    const children = (xobjects instanceof PDFDict ? xobjects.entries() : []).filter(
      (entry): entry is [PDFName, PDFRef] => entry[1] instanceof PDFRef,
    );
    const result = stripForm(doc, analysis, next, form, analysis.invisible.has(next.toString()));
    nodes.set(key, {
      ref: next,
      form,
      resources,
      xobjects: xobjects instanceof PDFDict ? xobjects : undefined,
      children,
      result,
      // Unreadable: left as it is, so it may still show text with the page's fonts.
      borrowsPageResources: !resources && (result?.textRemains ?? true),
    });
    for (const [, child] of children) pending.push(child);
  }

  // Which forms change: their own text, or (passed up to the forms that draw them) a nested form's.
  const drawnBy = new Map<string, FormNode[]>();
  const changed: FormNode[] = [];
  for (const node of nodes.values()) {
    let changes = !!node.result?.bytes;
    for (const [, child] of node.children) {
      const key = formKey(child);
      if (nodes.has(key)) {
        const parents = drawnBy.get(key) ?? [];
        parents.push(node);
        drawnBy.set(key, parents);
      } else if (forms.get(key)?.ref !== child) changes = true; // cleaned earlier, into a copy
    }
    if (changes) changed.push(node);
  }
  for (const node of changed) node.copy = doc.context.nextRef();
  for (let i = 0; i < changed.length; i++) {
    for (const parent of drawnBy.get(formKey((changed[i] as FormNode).ref)) ?? []) {
      if (parent.copy) continue;
      parent.copy = doc.context.nextRef();
      changed.push(parent);
    }
  }

  const drawnAs = (child: PDFRef) => {
    const key = formKey(child);
    return nodes.get(key)?.copy ?? forms.get(key)?.ref ?? child;
  };
  const childBorrows = (node: FormNode) =>
    node.children.some(([, child]) => {
      const key = formKey(child);
      return nodes.get(key)?.borrowsPageResources ?? forms.get(key)?.borrowsPageResources ?? true;
    });
  for (const node of changed) {
    const bytes = node.result?.bytes;
    let copy: PDFRawStream;
    if (bytes) {
      copy = doc.context.flateStream(bytes);
      for (const [k, v] of node.form.dict.entries()) {
        if (!['/Filter', '/DecodeParms', '/Length'].includes(k.toString())) copy.dict.set(k, v);
      }
    } else {
      copy = PDFRawStream.of(node.form.dict.clone(doc.context), node.form.contents);
    }
    if (node.resources) {
      let resources = node.resources;
      const repointed = node.children.filter(([, child]) => drawnAs(child) !== child);
      if (repointed.length && node.xobjects) {
        const xobjects = node.xobjects.clone(doc.context);
        for (const [name, child] of repointed) xobjects.set(name, drawnAs(child));
        resources = resources.clone(doc.context);
        resources.set(XOBJECT, xobjects);
      }
      if (bytes && !node.result?.textRemains && !childBorrows(node) && resources.has(FONT)) {
        resources = withoutFonts(doc, resources);
      }
      if (resources !== node.resources) copy.dict.set(RESOURCES, resources);
    }
    doc.context.assign(node.copy as PDFRef, copy);
  }

  for (const [key, node] of nodes) {
    forms.set(key, { ref: node.copy ?? node.ref, borrowsPageResources: node.borrowsPageResources });
    // Cleaned once for the whole document: its strip results are not needed any more.
    analysis.results.delete(key);
  }
  return forms.get(formKey(ref)) as CleanedForm;
}

/** A form stripped from the given starting state, cached so each form is tokenized once per state. */
function stripForm(
  doc: PDFDocument,
  analysis: FormAnalysis,
  ref: PDFRef,
  form: PDFRawStream,
  hidden: boolean,
): StripResult | null {
  const mode = hidden ? INVISIBLE : 0;
  const cached = analysis.results.get(formKey(ref)) ?? new Map<number, StripResult | null>();
  analysis.results.set(formKey(ref), cached);
  let result = cached.get(mode);
  if (result === undefined) {
    const content = decodeStream(form);
    const resources = resourcesOf(doc, form);
    result =
      content && stripInvisibleText(content, mode, drawsForm(doc, resources), type3Font(doc, resources));
    cached.set(mode, result);
  }
  return result;
}

/**
 * For the tokenizer: whether `name Do` paints an image over all of `view`, hiding whatever was drawn
 * there before (ADR 33). Only an image that can't be partly transparent counts: no soft mask, colour
 * key or stencil mask (/SMask, /Mask, /ImageMask, JPEG 2000's /SMaskInData), no optional content
 * (/OC) that a viewer could switch off, and a colour space that paints every sample (`paintsAll`). It
 * covers `view` when each corner of `view` lies inside the unit square the image is painted into.
 */
function coveringImage(doc: PDFDocument, resources: PDFDict | undefined, view: Area): Covers {
  const xobjects = xobjectsOf(doc, resources);
  return ({ name, ctm }) => {
    const image = doc.context.lookup(xobjects?.get(PDFName.of(name)));
    if (!(image instanceof PDFStream) || image.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') {
      return false;
    }
    const masked = ['SMask', 'Mask', 'OC'].some((key) => image.dict.has(PDFName.of(key)));
    const flag = (key: string) => {
      const value = image.dict.lookup(PDFName.of(key));
      return value !== undefined && !['false', '0'].includes(value.toString());
    };
    if (masked || flag('ImageMask') || flag('SMaskInData') || !paintsAll(doc, image)) return false;
    return insideUnitSquare(ctm, [
      [view.x, view.y],
      [view.x + view.width, view.y],
      [view.x, view.y + view.height],
      [view.x + view.width, view.y + view.height],
    ]);
  };
}

/** Colour space families in which every sample of an image is painted. */
const PAINTING_SPACES = new Set([
  '/DeviceGray',
  '/DeviceRGB',
  '/DeviceCMYK',
  '/CalGray',
  '/CalRGB',
  '/Lab',
  '/ICCBased',
]);

/**
 * Whether an image's colour space paints every sample: a device, CIE-based or ICC one, an indexed one
 * on such a base, or JPEG 2000's own. Not Separation or DeviceN, whose /None colorant paints nothing,
 * nor a colour space this can't tell.
 */
function paintsAll(doc: PDFDocument, image: PDFStream): boolean {
  const filters = doc.context.lookup(image.dict.get(PDFName.of('Filter')));
  const jpx = (filters instanceof PDFArray ? filters.asArray() : [filters]).some(
    (filter) => filter?.toString() === '/JPXDecode',
  );
  let space = doc.context.lookup(image.dict.get(PDFName.of('ColorSpace')));
  if (space === undefined) return jpx;
  if (space instanceof PDFArray && space.get(0)?.toString() === '/Indexed')
    space = doc.context.lookup(space.get(1));
  const family = space instanceof PDFArray ? space.get(0) : space;
  return family instanceof PDFName && PAINTING_SPACES.has(family.toString());
}

/** Whether every point maps, through the inverse of `m`, into the unit square (to within 0.1%). */
function insideUnitSquare(m: Matrix, points: [number, number][]): boolean {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!det) return false;
  return points.every(([x, y]) => {
    const [u, v] = [((x - e) * d - (y - f) * c) / det, ((y - f) * a - (x - e) * b) / det];
    return u >= -0.001 && u <= 1.001 && v >= -0.001 && v <= 1.001;
  });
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

/**
 * For the tokenizer: whether the font a stream selects as `name` may be a Type 3 font, whose glyphs
 * pdf.js paints in every render mode but 3 (ADR 34). Only fonts known to be of another type answer no.
 */
function type3Font(doc: PDFDocument, resources: unknown): (name: string | undefined) => boolean {
  const others = new Set<string>();
  const fonts = resources instanceof PDFDict ? doc.context.lookup(resources.get(FONT)) : undefined;
  if (fonts instanceof PDFDict) {
    for (const [name, ref] of fonts.entries()) {
      const font = doc.context.lookup(ref);
      const subtype = font instanceof PDFDict ? font.lookup(PDFName.of('Subtype')) : undefined;
      if (subtype instanceof PDFName && subtype.toString() !== '/Type3') others.add(name.toString());
    }
  }
  return (name) => name === undefined || !others.has(name);
}

function withoutFonts(doc: PDFDocument, resources: PDFDict): PDFDict {
  const copy = resources.clone(doc.context);
  copy.delete(FONT);
  return copy;
}

/**
 * A stream's decoded bytes, or `null` when they cannot be read reliably (an unsupported predictor, or
 * data its filter cannot decode): callers leave such a stream as it is.
 */
export function decodeStream(stream: unknown): Uint8Array | null {
  if (stream instanceof PDFRawStream) {
    const predictor = predictorOf(stream.dict);
    if (predictor === null) return null;
    let decoded: Uint8Array;
    try {
      decoded = decodePDFRawStream(stream).decode();
    } catch {
      return null; // corrupt data, or a filter pdf-lib does not support
    }
    return predictor ? undoPredictor(decoded, predictor) : decoded;
  }
  if (stream && typeof (stream as { getContents?: unknown }).getContents === 'function') {
    return (stream as { getContents(): Uint8Array }).getContents();
  }
  return new Uint8Array();
}

function isForm(object: unknown): object is PDFRawStream {
  return object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Form';
}

function resourcesOf(doc: PDFDocument, form: PDFRawStream): PDFDict | undefined {
  const resources = doc.context.lookup(form.dict.get(RESOURCES));
  return resources instanceof PDFDict ? resources : undefined;
}

function xobjectsOf(doc: PDFDocument, resources: PDFDict | undefined): PDFDict | undefined {
  const xobjects = resources && doc.context.lookup(resources.get(XOBJECT));
  return xobjects instanceof PDFDict ? xobjects : undefined;
}

/** A page's annotations: none when its /Annots is not an array, as pdf.js reads it. */
function annotationsOf(doc: PDFDocument, page: PDFPageLeaf): PDFObject[] {
  const annots = doc.context.lookup(page.get(PDFName.of('Annots')));
  return annots instanceof PDFArray ? annots.asArray() : [];
}

export interface PrepareFormsOptions {
  /** Cancels the job: `prepareForms` then rejects with an AbortError at its next step. */
  signal?: AbortSignal | undefined;
  /** Most draws followed in all, finding forms and their uses (`DRAW_WALK_LIMIT`); lower only in tests. */
  drawLimit?: number;
}

/** Draws (`Do`) left to follow, shared by every walk of one `prepareForms`. */
interface Budget {
  draws: number;
}

/** Counts one draw followed; past the budget, inherited-mode stripping is off for the document. */
function spend(budget: Budget): void {
  if (--budget.draws < 0) throw new Unsure('Too many draws');
}

/**
 * Prepares one assembly; call it once per memo, before any page is changed (`graftLayer` gives pages
 * their own resources, which would hide how the document shares them). It finds the forms whose text
 * in the render mode they inherit can be stripped as invisible, and caches what it tokenized for
 * `cleanPage`.
 *
 * A form starts with the graphics state of the place that draws it, so after `3 Tr /Fm0 Do` the text
 * Fm0 shows without setting a mode of its own is invisible. But only there: drawn elsewhere in another
 * mode the same text is visible and must stay, and one cleaned copy serves every OCR'd page. So that
 * text is stripped only when every use of the form is invisible (ADR 18).
 *
 * `pages` are all the pages the output shows (kept ones too), as pdf.js sees them: a use on a page
 * missing from this list would go unseen. `ocrPages` are the ones `cleanPage` will clean. Only forms
 * their content draws are tested; the other pages are walked only if some form's cleaning depends on the mode
 * it inherits, and only as far as they can lead to such a form. Yields to the browser as it goes.
 * Fails closed: if anything cannot be read for sure, a page outside `pages` is found in the document,
 * or more than `DRAW_WALK_LIMIT` draws are followed in all, no inherited-mode text is stripped. Rejects with an
 * AbortError, promptly, once `signal` aborts.
 */
export async function prepareForms(
  doc: PDFDocument,
  forms: FormMemo,
  pages: readonly PDFPageLeaf[],
  ocrPages: readonly PDFPageLeaf[],
  { signal, drawLimit = DRAW_WALK_LIMIT }: PrepareFormsOptions = {},
): Promise<void> {
  // Annotations of pages kept as is (an annotation shown by two pages, as broken files have, included).
  const ocr = new Set(ocrPages);
  const keptAnnotations = new Set<PDFDict>();
  for (const page of pages) {
    if (ocr.has(page)) continue;
    for (const entry of annotationsOf(doc, page)) {
      const annotation = doc.context.lookup(entry);
      if (annotation instanceof PDFDict) keptAnnotations.add(annotation);
    }
  }
  const analysis: FormAnalysis = { invisible: new Set(), results: new Map(), keptAnnotations };
  analyses.set(forms, analysis);
  const pace = pacer(signal);
  const budget: Budget = { draws: drawLimit };
  let drawn = new Map<string, { ref: PDFRef; form: PDFRawStream }>();
  try {
    drawn = await formsDrawnBy(doc, analysis, ocrPages, pace, budget);
    analysis.invisible = await formsInvisibleInEveryUse(doc, analysis, drawn, pages, pace, budget);
  } catch (error) {
    if (signal?.aborted) throw error;
    // Unsure: strip nothing whose visibility depends on where it is drawn.
    analysis.invisible = new Set();
  }
  // Keep what was tokenized only for forms an OCR'd page draws: cleaning reuses it.
  for (const key of [...analysis.results.keys()]) if (!drawn.has(key)) analysis.results.delete(key);
}

const abortError = () => new DOMException('Cancelled', 'AbortError');

/** Checks for cancellation at every step, and gives the browser a turn about every 15 ms of work. */
export function pacer(signal: AbortSignal | undefined): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (signal?.aborted) throw abortError();
    if (performance.now() - last < 15) return;
    await yieldToMain();
    last = performance.now();
    if (signal?.aborted) throw abortError();
  };
}

/** What a page's content draws, or `undefined` when it cannot be read for sure. */
function pageDraws(doc: PDFDocument, page: PDFPageLeaf): StripResult['draws'] | undefined {
  const contents = doc.context.lookup(page.get(PDFName.of('Contents')));
  const streams =
    contents instanceof PDFArray ? contents.asArray().map((s) => doc.context.lookup(s)) : [contents];
  const decoded = streams.map(decodeStream);
  if (decoded.some((d) => !d)) return undefined;
  return stripInvisibleText(concat(decoded as Uint8Array[], 10), 0, drawsForm(doc, page.Resources())).draws;
}

/**
 * The forms the OCR'd pages' content actually draws (`Do`), nested ones too, by memo key: not every
 * entry their resource dictionaries list. Content that cannot be read for sure leads to nothing, so
 * the forms behind it are cleaned without inherited-mode stripping. Iterative; strip results cached.
 * A form without resources of its own is followed once per resource dictionary it is drawn with (its
 * names resolve there), so cycles end; every draw followed is counted against `budget`.
 */
async function formsDrawnBy(
  doc: PDFDocument,
  analysis: FormAnalysis,
  ocrPages: readonly PDFPageLeaf[],
  pace: () => Promise<void>,
  budget: Budget,
): Promise<Map<string, { ref: PDFRef; form: PDFRawStream }>> {
  const found = new Map<string, { ref: PDFRef; form: PDFRawStream }>();
  /** By the resources a form draws with (object identity: they may be direct objects). */
  const entered = new Map<PDFDict | undefined, Set<string>>();
  type Work = { draws: () => StripResult['draws'] | undefined; resources: PDFDict | undefined };
  const work: Work[] = ocrPages.map((page) => ({
    draws: () => pageDraws(doc, page),
    resources: page.Resources(),
  }));
  while (work.length) {
    const { draws, resources } = work.pop() as Work;
    const xobjects = xobjectsOf(doc, resources);
    if (!xobjects) continue; // nothing it could draw
    await pace();
    for (const { name } of draws() ?? []) {
      spend(budget);
      const ref = xobjects.get(PDFName.of(name));
      const form = doc.context.lookup(ref);
      if (!(ref instanceof PDFRef) || !isForm(form)) continue;
      found.set(formKey(ref), { ref, form });
      // A form without resources of its own draws with those of the place that draws it.
      const formResources = resourcesOf(doc, form) ?? resources;
      const seen = entered.get(formResources) ?? new Set();
      entered.set(formResources, seen);
      if (seen.has(formKey(ref))) continue;
      seen.add(formKey(ref));
      work.push({ draws: () => stripForm(doc, analysis, ref, form, false)?.draws, resources: formResources });
    }
  }
  return found;
}

class Unsure extends Error {}

/** The forms (memo keys) among `drawn` whose inherited-mode text is invisible in every use. */
async function formsInvisibleInEveryUse(
  doc: PDFDocument,
  analysis: FormAnalysis,
  drawn: Map<string, { ref: PDFRef; form: PDFRawStream }>,
  pages: readonly PDFPageLeaf[],
  pace: () => Promise<void>,
  budget: Budget,
): Promise<Set<string>> {
  // Only forms whose cleaning depends on the inherited mode matter; usually there are none.
  const dependent = new Set<string>();
  for (const [key, { ref, form }] of drawn) {
    await pace();
    const visible = stripForm(doc, analysis, ref, form, false);
    const hidden = stripForm(doc, analysis, ref, form, true);
    if (!visible || !hidden) continue; // unreadable: left as it is anyway
    if (!sameBytes(visible.bytes, hidden.bytes)) dependent.add(key);
    else hidden.bytes = visible.bytes; // one copy in memory until the form is cleaned
  }
  if (!dependent.size) return new Set();

  const { drawnHidden, drawnVisible, accounted } = await drawsOfDependentForms(
    doc,
    analysis,
    dependent,
    pages,
    pace,
    budget,
  );

  // Every reference to a dependent form, in everything reachable from the document's catalog. A page
  // there that is not in `pages` may draw one where the walk did not look.
  const shown = new Set<PDFDict>(pages);
  const unaccounted = new Set<string>();
  const seen = new Set<string>();
  const queue: PDFRef[] = [];
  const scan = (object: unknown): void => {
    if (object instanceof PDFRef) {
      if (!seen.has(object.toString())) {
        seen.add(object.toString());
        queue.push(object);
      }
    } else if (object instanceof PDFDict) {
      if (object.get(PDFName.of('Type'))?.toString() === '/Page' && !shown.has(object)) {
        throw new Unsure('A page the output does not show');
      }
      for (const [key, value] of object.entries()) {
        if (value instanceof PDFRef && dependent.has(formKey(value)) && !accounted.get(object)?.has(key)) {
          unaccounted.add(formKey(value));
        }
        scan(value);
      }
    } else if (object instanceof PDFArray) {
      for (const value of object.asArray()) {
        if (value instanceof PDFRef && dependent.has(formKey(value))) unaccounted.add(formKey(value));
        scan(value);
      }
    } else if (object instanceof PDFStream) {
      scan(object.dict);
    }
  };
  scan(doc.context.trailerInfo.Root);
  scan(doc.context.trailerInfo.Info);
  for (let i = 0; i < queue.length; i++) {
    await pace();
    scan(doc.context.lookup(queue[i]));
  }

  const invisible = new Set<string>();
  for (const key of dependent) {
    if (drawnHidden.has(key) && !drawnVisible.has(key) && !unaccounted.has(key)) invisible.add(key);
  }
  return invisible;
}

/**
 * Walks `pages` and their annotation appearances, and the forms they draw, noting whether each
 * `dependent` form is drawn in the invisible render mode or another one, and the XObject dictionary
 * entries those draws went through. Content is only tokenized where its resources can lead to a
 * dependent form. Only "invisible or not" is tracked, so a form is entered at most twice per resource
 * dictionary it draws with, and strip results are cached. Iterative; every draw spends `budget`.
 */
async function drawsOfDependentForms(
  doc: PDFDocument,
  analysis: FormAnalysis,
  dependent: Set<string>,
  pages: readonly PDFPageLeaf[],
  pace: () => Promise<void>,
  budget: Budget,
) {
  type Work = { draws: () => StripResult['draws'] | undefined; resources: PDFDict | undefined };
  const work: Work[] = [];
  for (const page of pages) {
    const resources = page.Resources();
    work.push({ draws: () => pageDraws(doc, page), resources });
    for (const annot of annotationsOf(doc, page)) {
      const dict = doc.context.lookup(annot);
      const ap = dict instanceof PDFDict ? doc.context.lookup(dict.get(PDFName.of('AP'))) : undefined;
      if (!(ap instanceof PDFDict)) continue;
      for (const appearance of ap.values()) {
        const states = doc.context.lookup(appearance);
        const refs = states instanceof PDFDict ? states.values() : [appearance];
        for (const ref of refs) {
          const form = doc.context.lookup(ref);
          if (ref instanceof PDFRef && isForm(form)) {
            work.push({
              draws: () => stripForm(doc, analysis, ref, form, false)?.draws,
              resources: resourcesOf(doc, form),
            });
          }
        }
      }
    }
  }

  const leads = leadToForms(
    doc,
    work.map((w) => xobjectsOf(doc, w.resources)),
    dependent,
  );
  const drawnHidden = new Set<string>();
  const drawnVisible = new Set<string>();
  const accounted = new Map<PDFDict, Set<PDFName>>();
  const entered = new Map<PDFDict | undefined, Set<string>>();
  while (work.length) {
    const { draws, resources } = work.pop() as Work;
    const xobjects = xobjectsOf(doc, resources);
    if (!xobjects || !leads.has(xobjects)) continue; // nothing it draws can be a dependent form
    await pace();
    const list = draws();
    if (!list) throw new Unsure('A content stream could not be read for sure');
    for (const draw of list) {
      spend(budget);
      const name = PDFName.of(draw.name);
      const ref = xobjects.get(name);
      const form = doc.context.lookup(ref);
      if (!(ref instanceof PDFRef) || !isForm(form)) continue;
      const key = formKey(ref);
      const hidden = draw.renderMode === INVISIBLE;
      if (dependent.has(key)) {
        (hidden ? drawnHidden : drawnVisible).add(key);
        accounted.set(xobjects, (accounted.get(xobjects) ?? new Set()).add(name));
      }
      // A form without resources of its own draws with those of the place that draws it.
      const formResources = resourcesOf(doc, form) ?? resources;
      const seen = entered.get(formResources) ?? new Set();
      entered.set(formResources, seen);
      const state = `${key} ${hidden}`;
      if (seen.has(state)) continue;
      seen.add(state);
      work.push({
        draws: () => stripForm(doc, analysis, ref, form, hidden)?.draws,
        resources: formResources,
      });
    }
  }
  return { drawnHidden, drawnVisible, accounted };
}

/**
 * The XObject dictionaries, among those reachable from `roots` through forms' own resources, from which
 * one of `targets` can be drawn (directly or through nested forms). No content is read.
 */
function leadToForms(doc: PDFDocument, roots: (PDFDict | undefined)[], targets: Set<string>): Set<PDFDict> {
  const leads = new Set<PDFDict>();
  const drawnFrom = new Map<PDFDict, PDFDict[]>();
  const seen = new Set<PDFDict>();
  const pending = [...roots];
  while (pending.length) {
    const xobjects = pending.pop();
    if (!xobjects || seen.has(xobjects)) continue;
    seen.add(xobjects);
    for (const ref of xobjects.values()) {
      if (ref instanceof PDFRef && targets.has(formKey(ref))) leads.add(xobjects);
      const form = doc.context.lookup(ref);
      const nested = isForm(form) ? xobjectsOf(doc, resourcesOf(doc, form)) : undefined;
      if (!nested) continue;
      const parents = drawnFrom.get(nested) ?? [];
      parents.push(xobjects);
      drawnFrom.set(nested, parents);
      pending.push(nested);
    }
  }
  const queue = [...leads];
  for (let i = 0; i < queue.length; i++) {
    for (const parent of drawnFrom.get(queue[i] as PDFDict) ?? []) {
      if (leads.has(parent)) continue;
      leads.add(parent);
      queue.push(parent);
    }
  }
  return leads;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
