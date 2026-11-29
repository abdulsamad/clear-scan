import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  PDFPage,
  type PDFPageLeaf,
  PDFStream,
} from 'pdf-lib';
import { decodeStream } from './strip/page';
import { concat } from './strip/tokenizer';

const CONTENTS = PDFName.of('Contents');
const RESOURCES = PDFName.of('Resources');
const XOBJECT = PDFName.of('XObject');

/**
 * A new PDF holding only the given pages (0-based, in the order given), so OCR can be tried on a
 * few pages through the unchanged pipeline. Pages are copied as they are, old text layer included,
 * but without images that only other pages draw. The source document is not modified.
 */
export async function extractPages(source: PDFDocument, indices: readonly number[]): Promise<Uint8Array> {
  const count = source.getPageCount();
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= count)
      throw new RangeError(`Page index ${index} is outside this ${count}-page PDF`);
  }
  const sample = await PDFDocument.create({ updateMetadata: false });
  // As pdf-lib's copyPages does, but each page is first narrowed to the XObjects it draws.
  const copier = PDFObjectCopier.for(source.context, sample.context);
  for (const index of indices) {
    const page = copier.copy(drawnXObjectsOnly(source, source.getPage(index).node));
    sample.addPage(PDFPage.of(page, sample.context.register(page), sample));
  }
  return sample.save({ useObjectStreams: false });
}

/**
 * Many files give every page one shared resource dictionary listing every image in the file. Copied
 * as is, a three-page sample would carry them all. This returns an unregistered clone of the page
 * whose resources list only the XObjects its content draws - or the page itself, unchanged, whenever
 * that can't be told for certain.
 */
function drawnXObjectsOnly(doc: PDFDocument, page: PDFPageLeaf): PDFPageLeaf {
  const resources = page.Resources();
  const xobjects = resources && doc.context.lookup(resources.get(XOBJECT));
  if (!resources || !(xobjects instanceof PDFDict)) return page;
  const drawn = drawnNames(pageContent(doc, page));
  if (!drawn) return page;

  const kept = doc.context.obj({});
  const matched = new Set<string>();
  for (const [key, value] of xobjects.entries()) {
    const name = key.decodeText();
    if (!drawn.has(name)) continue;
    // A form without resources of its own draws with the page's, so every entry may be in use.
    const target = doc.context.lookup(value);
    if (target instanceof PDFStream && target.dict.get(PDFName.of('Subtype'))?.toString() === '/Form') {
      if (!(doc.context.lookup(target.dict.get(RESOURCES)) instanceof PDFDict)) return page;
    }
    kept.set(key, value);
    matched.add(name);
  }
  // A drawn name missing from the dictionary means the scan went wrong somewhere: keep everything.
  if (matched.size !== drawn.size) return page;
  if (kept.entries().length === xobjects.entries().length) return page;

  const narrowed = resources.clone(doc.context);
  narrowed.set(XOBJECT, kept);
  const clone = page.clone(doc.context);
  clone.set(RESOURCES, narrowed);
  return clone;
}

function pageContent(doc: PDFDocument, page: PDFPageLeaf): Uint8Array {
  const contents = doc.context.lookup(page.get(CONTENTS));
  const streams: unknown[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)));
  } else if (contents) {
    streams.push(contents);
  }
  return concat(streams.map(decodeStream), 10);
}

// `Do` as an operator (not part of a name or a longer word), and a name operand right before one.
const DO_OPERATOR = /(?:^|[\s\])>])Do(?=[\s/[(<%]|$)/g;
const NAME_THEN_DO = /\/([^\s/[\]()<>{}%]+)\s+Do(?=[\s/[(<%]|$)/g;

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
