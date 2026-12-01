// The one list of pages that drawing, reading and adding text agree on (ADR 20). pdf.js draws and
// reads the pages; pdf-lib adds the text layers. Each walks the page tree its own way, and on a
// damaged tree they disagree: pdf-lib skips a page without /Type /Page, overflows the stack on a
// loop in /Kids, and lists a page object named twice as one page with two numbers. Going by page
// number, text then lands on the wrong page or the job fails after every page has been read.
// So the list is pdf.js's (what the preview shows and recognition reads), and each entry is the
// very page object pdf.js read, looked up by reference in pdf-lib's copy. Placing text never uses
// pdf-lib's own page-tree walk.

import {
  PDFDict,
  type PDFDocument,
  PDFName,
  PDFNull,
  type PDFObject,
  PDFPage,
  PDFPageLeaf,
  PDFPageTree,
  PDFRef,
} from 'pdf-lib';
import { OcrError } from './open';

const PARENT = PDFName.of('Parent');
/** The entries a page takes from its ancestors when it has none of its own (same in pdf.js and pdf-lib). */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((key) => PDFName.of(key));

/** What the list needs from pdf.js's copy of the file (a `PDFDocumentProxy`). */
export interface PageSource {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<{ readonly ref: { num: number; gen: number } | null }>;
}

const damaged = (cause?: unknown) =>
  new OcrError(
    "This PDF's list of pages is damaged, so text can't be added to it safely. If it opens in a PDF " +
      'reader, save a new copy from there and try that.',
    'unreadable',
    { cause },
  );

/**
 * The document's pages in pdf.js's order, as pdf-lib pages of `editable` (the same file). A page
 * object listed twice comes back as the same `PDFPage` both times: it is one page, so it gets one
 * text layer. Page objects pdf-lib didn't recognise (no /Type) are given their type in memory;
 * what is saved stays as it was. A /Parent chain that loops is cut where it closes, once each page
 * on it has what pdf.js inherits for it (see cutLoops). Throws `OcrError` when the file has no
 * pages, or when a page can't be matched or its /Parent chain can't be climbed.
 */
export async function pageList(source: PageSource, editable: PDFDocument): Promise<PDFPage[]> {
  const found = await Promise.all(
    Array.from({ length: source.numPages }, (_, i) =>
      source.getPage(i + 1).then(
        (page) => ({ ref: page.ref, error: null }),
        (error: unknown) => ({ ref: null, error }),
      ),
    ),
  );
  // pdf.js can count pages it then can't find (an empty file whose page count says 1).
  if (found.every(({ ref }) => !ref))
    throw new OcrError('This PDF has no pages.', 'unreadable', { cause: found[0]?.error });
  const pages = new Map<string, PDFPage>();
  const looping: { leaf: PDFPageLeaf; closing: PDFDict }[] = [];
  const list = found.map(({ ref, error }) => {
    if (!ref) throw damaged(error);
    const key = `${ref.num} ${ref.gen}`;
    let page = pages.get(key);
    if (!page) {
      const pageRef = PDFRef.of(ref.num, ref.gen);
      const leaf = pageLeaf(editable, pageRef);
      const closing = typedAncestors(editable, leaf);
      if (closing) looping.push({ leaf, closing });
      page = PDFPage.of(leaf, pageRef, editable);
      pages.set(key, page);
    }
    return page;
  });
  // Only once every page's chain has been climbed as it is in the file: a cut changes other chains.
  cutLoops(looping);
  return list;
}

/** The page object at `ref` as a pdf-lib page leaf. */
function pageLeaf(doc: PDFDocument, ref: PDFRef): PDFPageLeaf {
  const node = doc.context.lookup(ref);
  if (!(node instanceof PDFDict)) throw damaged();
  if (node instanceof PDFPageLeaf) return node;
  // pdf.js takes any dictionary without /Kids for a page; pdf-lib only one marked /Type /Page.
  const leaf = PDFPageLeaf.fromMapWithContext(new Map(node.entries()), doc.context);
  doc.context.assign(ref, leaf);
  return leaf;
}

/**
 * pdf-lib reads a page's inherited size, rotation and resources by climbing its /Parent links,
 * recursively and only through nodes marked /Type /Pages: a loop overflows the stack and an unmarked
 * node throws. pdf.js stops at the first node it has already passed and needs no type. Unmarked
 * ancestors get their type in memory (nothing saved changes). A /Parent pointing at nothing (a
 * missing object, or null) ends the chain, as in pdf.js and pdf-lib. A /Parent that is something
 * other than a dictionary is refused, and so is a null /Parent on a /Pages node, which pdf-lib's
 * climb can't pass. Returns the node whose /Parent closes a loop, or null when the chain ends.
 */
function typedAncestors(doc: PDFDocument, leaf: PDFPageLeaf): PDFDict | null {
  const seen = new Set<PDFDict>([leaf]);
  let child: PDFDict = leaf;
  for (;;) {
    const entry = child.get(PARENT);
    if (entry === undefined) return null;
    const found = doc.context.lookup(entry);
    if (found === undefined) return null;
    if (found === PDFNull && child instanceof PDFPageLeaf) return null;
    if (!(found instanceof PDFDict)) throw damaged();
    if (seen.has(found)) return child;
    seen.add(found);
    let parent: PDFDict = found;
    if (!(found instanceof PDFPageTree || found instanceof PDFPageLeaf)) {
      parent = PDFPageTree.fromMapWithContext(new Map(found.entries()), doc.context);
      if (entry instanceof PDFRef) doc.context.assign(entry, parent);
      else child.set(PARENT, parent);
      seen.add(parent);
    }
    child = parent;
  }
}

/**
 * Pages whose /Parent chain loops (ADR 27). pdf.js reads each page's inherited entries up to the
 * first node it passes twice; pdf-lib's climb never ends, and would also hang copying the page into a
 * sample. Each such page first gets, on itself, every inherited entry it lacks, with the value pdf.js
 * reads for it; then each loop is cut where a page's climb closed it (that node's /Parent is removed).
 * pdf-lib's climb then ends, and every viewer, whatever it does with a loop, sees the values pdf.js
 * used. This is saved: the output's tree no longer loops. Chains that don't loop are untouched.
 */
function cutLoops(looping: readonly { leaf: PDFPageLeaf; closing: PDFDict }[]): void {
  const values = looping.map(({ leaf }) => INHERITED.map((key) => inheritedEntry(leaf, key)));
  for (const [i, { leaf }] of looping.entries()) {
    for (const [k, key] of INHERITED.entries()) {
      const value = values[i]?.[k];
      if (value !== undefined && leaf.get(key) === undefined) leaf.set(key, value);
    }
  }
  for (const { closing } of looping) closing.delete(PARENT);
}

/**
 * An inheritable page entry as written (a reference stays a reference), from the page or its nearest
 * ancestor that has it, even if that value is unusable, as pdf.js reads it. The climb stops at the
 * first node it would pass twice.
 */
export function inheritedEntry(page: PDFPageLeaf, key: PDFName): PDFObject | undefined {
  const seen = new Set<PDFDict>();
  for (let node: PDFObject | undefined = page; node instanceof PDFDict && !seen.has(node);) {
    seen.add(node);
    const value = node.get(key);
    if (value !== undefined) return value;
    node = page.context.lookup(node.get(PARENT));
  }
  return undefined;
}
