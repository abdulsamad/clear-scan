import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { removeUnreachableObjects, saveCompact } from '../src/compact';
import { loadEditable } from '../src/xref';

// Files that define an object more than once. pdf.js follows the xref; pdf-lib on its own keeps the last
// copy in the file. loadEditable must give pdf-lib the copies pdf.js uses (ADR 19), so each test checks
// the page order against both the expected answer and pdf.js itself.

const PAGES = [3, 4, 5];
const kids = (order: readonly number[]) => order.map((n) => `${n} 0 R`).join(' ');
const pagesDict = (order: readonly number[]) =>
  `<< /Type /Pages /Kids [${kids(order)}] /Count ${order.length} >>`;
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>';

/** Latin-1 PDF writer: objects, raw bytes, and xref sections that point at what was written. */
class Writer {
  readonly offsets = new Map<number, number>();
  text: string;
  /** Offsets count from `%PDF-`, as readers do when junk comes before it. */
  private readonly headerAt: number;

  constructor(junk = '') {
    this.text = `${junk}%PDF-1.7\n`;
    this.headerAt = junk.length;
  }

  get pos(): number {
    return this.text.length - this.headerAt;
  }

  obj(num: number, body: string): this {
    this.offsets.set(num, this.pos);
    this.text += `${num} 0 obj\n${body}\nendobj\n`;
    return this;
  }

  /** Writes a classic xref table for `nums` (at their latest offsets) and its trailer; returns its offset. */
  table(nums: readonly number[], trailer: string, shift = 0): number {
    const at = this.pos;
    let x = 'xref\n0 1\n0000000000 65535 f \n';
    for (const num of [...nums].sort((a, b) => a - b)) {
      x += `${num} 1\n${String(this.offsets.get(num)! + shift).padStart(10, '0')} 00000 n \n`;
    }
    this.text += `${x}trailer\n${trailer}\n`;
    return at;
  }

  /** An uncompressed xref stream (W [1 4 1]) for the given entries; returns its offset. */
  xrefStream(
    num: number,
    entries: ReadonlyMap<number, [type: number, field2: number, field3: number]>,
    extra: string,
  ): number {
    const at = this.pos;
    const nums = [...entries.keys()].sort((a, b) => a - b);
    let data = '';
    const index: number[] = [];
    for (const n of nums) {
      const [type, f2, f3] = entries.get(n)!;
      index.push(n, 1);
      data += String.fromCharCode(type, (f2 >>> 24) & 255, (f2 >>> 16) & 255, (f2 >>> 8) & 255, f2 & 255, f3);
    }
    this.offsets.set(num, at);
    this.text +=
      `${num} 0 obj\n<< /Type /XRef /W [1 4 1] /Index [${index.join(' ')}] /Size ${Math.max(...nums) + 1} ${extra}` +
      ` /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
    return at;
  }

  /** An uncompressed object stream holding `objects` (number -> body). */
  objectStream(num: number, objects: ReadonlyMap<number, string>): this {
    let header = '';
    let body = '';
    for (const [n, text] of objects) {
      header += `${n} ${body.length} `;
      body += `${text}\n`;
    }
    const data = header + body;
    return this.obj(
      num,
      `<< /Type /ObjStm /N ${objects.size} /First ${header.length} /Length ${data.length} >>\nstream\n${data}\nendstream`,
    );
  }

  end(startxref: number): Uint8Array {
    this.text += `startxref\n${startxref}\n%%EOF\n`;
    return Uint8Array.from(this.text, (c) => c.charCodeAt(0));
  }
}

/** Catalog 1, page tree 2 with kids in `order`, pages 3 to 5. */
function base(order: readonly number[] = PAGES, junk = ''): Writer {
  const w = new Writer(junk).obj(1, '<< /Type /Catalog /Pages 2 0 R >>').obj(2, pagesDict(order));
  for (const n of PAGES) w.obj(n, PAGE);
  return w;
}

async function pdfLibOrder(bytes: Uint8Array): Promise<number[]> {
  const doc = await loadEditable(bytes);
  return doc.getPages().map((page) => page.ref.objectNumber);
}

async function pdfjsOrder(bytes: Uint8Array): Promise<number[]> {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const order: number[] = [];
    for (let i = 1; i <= doc.numPages; i++) order.push((await doc.getPage(i)).ref!.num);
    return order;
  } finally {
    await task.destroy();
  }
}

async function expectOrder(bytes: Uint8Array, expected: readonly number[]): Promise<void> {
  expect(await pdfjsOrder(bytes)).toEqual(expected);
  expect(await pdfLibOrder(bytes)).toEqual(expected);
}

describe('loadEditable: objects defined more than once', () => {
  it('uses the copy the xref points at, not a stray later copy', async () => {
    const w = base();
    const xref = w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>');
    // The stray copy comes after the table, so the table still points at the first one.
    w.text += `2 0 obj\n${pagesDict([5, 4, 3])}\nendobj\n`;
    await expectOrder(w.end(xref), [3, 4, 5]);
  });

  it('uses the copy the xref points at when the stray copy comes before the real one', async () => {
    const w = new Writer().obj(1, '<< /Type /Catalog /Pages 2 0 R >>').obj(2, pagesDict([5, 4, 3]));
    w.obj(2, pagesDict([4, 3, 5]));
    w.text += `2 0 obj\n${pagesDict([3, 5, 4])}\nendobj\n`;
    for (const n of PAGES) w.obj(n, PAGE);
    // The xref points at the middle copy: neither the first nor the last.
    await expectOrder(w.end(w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>')), [4, 3, 5]);
  });

  it('keeps the newest revision of an incremental update (/Prev chain)', async () => {
    const w = base([3, 4, 5]);
    const first = w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>');
    w.text += `startxref\n${first}\n%%EOF\n`;
    w.obj(2, pagesDict([5, 3, 4]));
    const second = w.table([2], `<< /Size 6 /Root 1 0 R /Prev ${first} >>`);
    await expectOrder(w.end(second), [5, 3, 4]);
  });

  it('ignores a copy appended after the last revision', async () => {
    const w = base([3, 4, 5]);
    const first = w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>');
    w.text += `startxref\n${first}\n%%EOF\n`;
    w.obj(2, pagesDict([4, 5, 3]));
    const second = w.table([2], `<< /Size 6 /Root 1 0 R /Prev ${first} >>`);
    w.text += `startxref\n${second}\n%%EOF\n`;
    // A stray copy after everything, then the same startxref again (as a careless tool would write).
    w.text += `2 0 obj\n${pagesDict([5, 4, 3])}\nendobj\n`;
    await expectOrder(w.end(second), [4, 5, 3]);
  });

  it('reads an object from its object stream when the xref stream says so', async () => {
    const w = new Writer().obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    for (const n of PAGES) w.obj(n, PAGE);
    w.objectStream(6, new Map([[2, pagesDict([4, 5, 3])]]));
    // A stray top-level copy after the object stream: pdf-lib alone would keep it.
    w.text += `2 0 obj\n${pagesDict([5, 4, 3])}\nendobj\n`;
    const entries = new Map<number, [number, number, number]>([
      [0, [0, 0, 255]],
      [1, [1, w.offsets.get(1)!, 0]],
      [2, [2, 6, 0]],
      [3, [1, w.offsets.get(3)!, 0]],
      [4, [1, w.offsets.get(4)!, 0]],
      [5, [1, w.offsets.get(5)!, 0]],
      [6, [1, w.offsets.get(6)!, 0]],
    ]);
    const at = w.xrefStream(7, new Map([...entries, [7, [1, w.pos, 0]]]), '/Root 1 0 R');
    await expectOrder(w.end(at), [4, 5, 3]);
  });

  it('keeps an incremental update that replaces an object-stream member (xref streams, /Prev)', async () => {
    const w = new Writer().obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    for (const n of PAGES) w.obj(n, PAGE);
    w.objectStream(6, new Map([[2, pagesDict([3, 4, 5])]]));
    const firstEntries = new Map<number, [number, number, number]>([
      [0, [0, 0, 255]],
      [1, [1, w.offsets.get(1)!, 0]],
      [2, [2, 6, 0]],
      [3, [1, w.offsets.get(3)!, 0]],
      [4, [1, w.offsets.get(4)!, 0]],
      [5, [1, w.offsets.get(5)!, 0]],
      [6, [1, w.offsets.get(6)!, 0]],
      [7, [1, w.pos, 0]],
    ]);
    const first = w.xrefStream(7, firstEntries, '/Root 1 0 R');
    w.text += `startxref\n${first}\n%%EOF\n`;
    w.obj(2, pagesDict([5, 3, 4]));
    const updateEntries = new Map<number, [number, number, number]>([
      [2, [1, w.offsets.get(2)!, 0]],
      [8, [1, w.pos, 0]],
    ]);
    const second = w.xrefStream(8, updateEntries, `/Root 1 0 R /Prev ${first}`);
    await expectOrder(w.end(second), [5, 3, 4]);
  });

  it('follows /XRefStm in a hybrid file', async () => {
    const w = new Writer().obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    for (const n of PAGES) w.obj(n, PAGE);
    w.objectStream(6, new Map([[2, pagesDict([5, 3, 4])]]));
    // A stray top-level copy that a pre-1.5 reader would see; the hidden xref stream says obj 2 is in 6.
    w.text += `2 0 obj\n${pagesDict([4, 3, 5])}\nendobj\n`;
    const stream = w.xrefStream(7, new Map([[2, [2, 6, 0]]]), '');
    const table = w.table([1, 3, 4, 5, 6], `<< /Size 8 /Root 1 0 R /XRefStm ${stream} >>`);
    await expectOrder(w.end(table), [5, 3, 4]);
  });

  it('counts offsets from %PDF- when junk comes before it', async () => {
    const w = base([3, 4, 5], 'JUNK'.repeat(50) + '\n');
    const xref = w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>');
    w.text += `2 0 obj\n${pagesDict([5, 4, 3])}\nendobj\n`;
    await expectOrder(w.end(xref), [3, 4, 5]);
  });

  it('keeps the last copy when the xref is damaged, as pdf.js does when it rebuilds the xref', async () => {
    const w = base([3, 4, 5]);
    w.text += `2 0 obj\n${pagesDict([5, 4, 3])}\nendobj\n`;
    // Every offset off by 7: pdf.js finds a bad entry, scans the file instead and keeps the last copy.
    const xref = w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>', 7);
    await expectOrder(w.end(xref), [5, 4, 3]);
  });

  it('leaves files without duplicates as pdf-lib reads them', async () => {
    const w = base([5, 3, 4]);
    await expectOrder(w.end(w.table([1, 2, 3, 4, 5], '<< /Size 6 /Root 1 0 R >>')), [5, 3, 4]);
  });
});

/** Text pdf.js shows on page 1. */
async function pdfjsText(bytes: Uint8Array): Promise<string> {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  } finally {
    await task.destroy();
  }
}

/**
 * One page whose content stream (4 0 R) is defined twice: the xref points at "Real", a stray later copy
 * says "Stray". `badEntry` puts one xref entry 3 bytes off.
 */
function strayContent(badEntry?: number): Uint8Array {
  const stream = (text: string) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const w = new Writer().obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  w.obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  w.obj(
    3,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
  );
  w.obj(4, stream('BT /F1 24 Tf 20 100 Td (Real) Tj ET'));
  w.obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  w.obj(6, '<< /Producer (scanner) >>');
  w.text += `4 0 obj\n${stream('BT /F1 24 Tf 20 100 Td (Stray) Tj ET')}\nendobj\n`;
  if (badEntry !== undefined) w.offsets.set(badEntry, w.offsets.get(badEntry)! + 3);
  return w.end(w.table([1, 2, 3, 4, 5, 6], '<< /Size 7 /Root 1 0 R /Info 6 0 R >>'));
}

describe('loadEditable: a bad xref entry', () => {
  // pdf.js rebuilds its xref only when opening the document meets the bad entry; elsewhere it keeps
  // the xref. A page kept as is must still look the same after saving.
  const cases: [string, number | undefined, string][] = [
    ['no bad entry', undefined, 'Real'],
    ['a bad entry pdf.js never needs to open the file (/Info)', 6, 'Real'],
    ['a bad entry on the way to the first page', 3, 'Stray'],
  ];
  for (const [name, badEntry, shown] of cases) {
    it(`shows what pdf.js shows: ${name}`, async () => {
      const input = strayContent(badEntry);
      const doc = await loadEditable(input);
      removeUnreachableObjects(doc);
      const output = await saveCompact(doc);
      expect({ input: await pdfjsText(input), output: await pdfjsText(output) }).toEqual({
        input: shown,
        output: shown,
      });
    });
  }
});
