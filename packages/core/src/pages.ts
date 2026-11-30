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
  PDFPage,
  PDFPageLeaf,
  PDFPageTree,
  PDFRef,
} from 'pdf-lib';
import { OcrError } from './open';

const PARENT = PDFName.of('Parent');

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
 * what is saved stays as it was. Throws `OcrError` when the file has no pages, or when a page can't
 * be matched or its inherited attributes can't be read without looping.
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
  return found.map(({ ref, error }) => {
    if (!ref) throw damaged(error);
    const key = `${ref.num} ${ref.gen}`;
    let page = pages.get(key);
    if (!page) {
      const pageRef = PDFRef.of(ref.num, ref.gen);
      page = PDFPage.of(pageLeaf(editable, pageRef), pageRef, editable);
      pages.set(key, page);
    }
    return page;
  });
}

/** The page object at `ref` as a pdf-lib page leaf, its /Parent chain checked (see typedAncestors). */
function pageLeaf(doc: PDFDocument, ref: PDFRef): PDFPageLeaf {
  const node = doc.context.lookup(ref);
  if (!(node instanceof PDFDict)) throw damaged();
  let leaf: PDFPageLeaf;
  if (node instanceof PDFPageLeaf) {
    leaf = node;
  } else {
    // pdf.js takes any dictionary without /Kids for a page; pdf-lib only one marked /Type /Page.
    leaf = PDFPageLeaf.fromMapWithContext(new Map(node.entries()), doc.context);
    doc.context.assign(ref, leaf);
  }
  typedAncestors(doc, leaf);
  return leaf;
}

/**
 * pdf-lib reads a page's inherited size, rotation and resources by climbing its /Parent links,
 * recursively and only through nodes marked /Type /Pages: a loop overflows the stack and an unmarked
 * node throws. pdf.js stops at a loop and needs no type. Unmarked ancestors get their type in memory
 * (nothing saved changes). A /Parent pointing at nothing (a missing object, or null) ends the chain,
 * as in pdf.js and pdf-lib. A loop, or a /Parent that is something other than a dictionary, is
 * refused; so is a null /Parent on a /Pages node, which pdf-lib's climb can't pass.
 */
function typedAncestors(doc: PDFDocument, leaf: PDFPageLeaf): void {
  const seen = new Set<PDFDict>([leaf]);
  let child: PDFDict = leaf;
  for (;;) {
    const entry = child.get(PARENT);
    if (entry === undefined) return;
    const found = doc.context.lookup(entry);
    if (found === undefined) return;
    if (found === PDFNull && child instanceof PDFPageLeaf) return;
    if (!(found instanceof PDFDict) || seen.has(found)) throw damaged();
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
