import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  folderStem,
  freeStem,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  makeZip,
  safeStem,
  saveToFolder,
  uniqueStems,
  zipEntries,
  zipLimit,
} from '../src/save';

describe('uniqueStems', () => {
  it('leaves different stems alone', () => {
    expect(uniqueStems(['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('numbers a repeated stem the way a file manager does', () => {
    expect(uniqueStems(['scan', 'scan', 'other', 'scan'])).toEqual(['scan', 'scan (2)', 'other', 'scan (3)']);
  });

  it('compares without regard to case, as Windows and macOS do', () => {
    expect(uniqueStems(['Scan', 'scan', 'SCAN'])).toEqual(['Scan', 'scan (2)', 'SCAN (3)']);
  });

  it('skips a number a real stem takes, before or after it: a stem keeps its own name', () => {
    expect(uniqueStems(['scan (2)', 'scan', 'scan'])).toEqual(['scan (2)', 'scan', 'scan (3)']);
    expect(uniqueStems(['scan', 'scan', 'scan (2)'])).toEqual(['scan', 'scan (3)', 'scan (2)']);
    expect(uniqueStems(['scan', 'scan', 'Scan (2)'])).toEqual(['scan', 'scan (3)', 'Scan (2)']);
  });
});

describe('safeStem', () => {
  it('replaces what would make a folder in a ZIP or be refused as a name', () => {
    expect(safeStem('a/b\\c')).toBe('a_b_c');
    expect(safeStem('q: "x"?')).toBe('q_ _x__');
    expect(safeStem('plain name (1)')).toBe('plain name (1)');
  });
});

describe('folderStem', () => {
  it('also takes out what Chromium refuses in a folder: ~, control and format characters, a leading space', () => {
    expect(folderStem('~draft~')).toBe('_draft_');
    expect(folderStem('a\u0085b\u007f')).toBe('a_b_');
    expect(folderStem('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645')).toBe(
      '\u0645\u06cc\u062e\u0648\u0627\u0647\u0645',
    );
    expect(folderStem('\u202ereport\ufeff')).toBe('report');
    expect(folderStem('  scan ')).toBe('scan ');
    expect(folderStem('a/b')).toBe('a_b');
  });

  it('leaves an ordinary name as it is', () => {
    expect(folderStem('Invoice 2026-03 (final).v2')).toBe('Invoice 2026-03 (final).v2');
  });
});

const blob = (size: number) => new Blob([new Uint8Array(size)]);

describe('zipEntries', () => {
  it('holds each file as -ocr.pdf and -ocr.txt, the PDF stored and the text deflated', () => {
    const entries = zipEntries([{ stem: 'report', pdf: blob(1), text: blob(1) }]);
    expect(entries.map(({ name, deflate }) => [name, deflate])).toEqual([
      ['report-ocr.pdf', false],
      ['report-ocr.txt', true],
    ]);
  });

  it('gives two inputs both named scan.pdf different names, PDF and text alike', () => {
    const file = { stem: 'scan', pdf: blob(1), text: blob(1) };
    const names = zipEntries([file, file]).map((entry) => entry.name);
    expect(names).toEqual(['scan-ocr.pdf', 'scan-ocr.txt', 'scan (2)-ocr.pdf', 'scan (2)-ocr.txt']);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(4);
  });
});

describe('zipLimit', () => {
  const named = (size: number, name = 'a.pdf') => ({ name, blob: { size } as Blob });

  it('lets an ordinary batch through', () => {
    expect(zipLimit([named(5_000_000), named(2_000, 'a.txt')])).toBeNull();
    expect(zipLimit([])).toBeNull();
  });

  it('refuses a batch that would pass 4 GB, with a margin for headers', () => {
    expect(zipLimit([named(3_000_000_000), named(1_300_000_000)])).toBe('size');
    expect(zipLimit([named(MAX_ZIP_BYTES - 1000)])).toBeNull();
    expect(zipLimit([named(MAX_ZIP_BYTES - 1000), named(2000, 'b.txt')])).toBe('size');
    expect(MAX_ZIP_BYTES).toBeLessThan(2 ** 32 - 1);
  });

  it('refuses more than 65,535 files, the most a ZIP without ZIP64 counts', () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) => named(1, `${i}.txt`));
    expect(zipLimit(many(MAX_ZIP_ENTRIES))).toBeNull();
    expect(zipLimit(many(MAX_ZIP_ENTRIES + 1))).toBe('entries');
  });
});

describe('freeStem', () => {
  const folder = (...names: string[]) => {
    const files = new Set(names);
    return async (name: string) => files.has(name);
  };

  it('uses the stem when nothing is in the way', async () => {
    expect(await freeStem('scan', folder())).toBe('scan');
    expect(await freeStem('scan', folder('other-ocr.pdf'))).toBe('scan');
  });

  it('never takes a name that exists: the next free number', async () => {
    expect(await freeStem('scan', folder('scan-ocr.pdf'))).toBe('scan (2)');
    expect(await freeStem('scan', folder('scan-ocr.pdf', 'scan (2)-ocr.pdf'))).toBe('scan (3)');
  });

  it("gives a file's PDF and text the same number, even if only one of them exists", async () => {
    expect(await freeStem('scan', folder('scan-ocr.txt'))).toBe('scan (2)');
    expect(await freeStem('scan', folder('scan-ocr.pdf', 'scan (2)-ocr.txt'))).toBe('scan (3)');
  });
});

describe('makeZip', () => {
  const text = (s: string) => new Blob([s]);
  const pdf = new Uint8Array(70_000).map((_, i) => (i * 7) % 251);

  it('writes a ZIP that reads back: names, PDF bytes, text, in order', async () => {
    const progress: number[] = [];
    const zip = await makeZip(
      zipEntries([
        { stem: 'scan', pdf: new Blob([pdf]), text: text('first page text\n'.repeat(5000)) },
        { stem: 'scan', pdf: new Blob([pdf]), text: text('') },
      ]),
      (fraction) => progress.push(fraction),
    );
    expect(zip.type).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toEqual([
      'scan-ocr.pdf',
      'scan-ocr.txt',
      'scan (2)-ocr.pdf',
      'scan (2)-ocr.txt',
    ]);
    expect(files['scan-ocr.pdf']).toEqual(pdf);
    expect(new TextDecoder().decode(files['scan-ocr.txt'])).toBe('first page text\n'.repeat(5000));
    expect(files['scan (2)-ocr.txt']).toHaveLength(0);
    // Progress only moves forward and ends at the whole input.
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
  });

  it('stores a PDF as it is and deflates text', async () => {
    const zip = await makeZip(
      zipEntries([{ stem: 'a', pdf: new Blob([pdf]), text: text('x'.repeat(100_000)) }]),
      () => {},
    );
    // A stored entry takes its own size plus headers; deflated text of one repeated letter takes little.
    expect(zip.size).toBeGreaterThan(pdf.length);
    expect(zip.size).toBeLessThan(pdf.length + 2000);
  });
});

describe('saveToFolder', () => {
  /** A folder as the File System Access API gives it, holding `names`; `refuse` can't be written. */
  const makeFolder = (names: string[], refuse?: string) => {
    const files = new Map(names.map((name) => [name, '']));
    const removed: string[] = [];
    const folder = {
      async getFileHandle(name: string, options?: { create?: boolean }) {
        if (!files.has(name)) {
          if (!options?.create) throw new DOMException('missing', 'NotFoundError');
          files.set(name, '');
        }
        return {
          async createWritable() {
            if (name === refuse) throw new DOMException('no space', 'QuotaExceededError');
            const chunks: Uint8Array[] = [];
            return new WritableStream<Uint8Array>({
              write: (chunk) => void chunks.push(chunk),
              close: () =>
                void files.set(
                  name,
                  new TextDecoder().decode(new Uint8Array(chunks.flatMap((chunk) => [...chunk]))),
                ),
            });
          },
        };
      },
      async removeEntry(name: string) {
        files.delete(name);
        removed.push(name);
      },
    };
    return { folder, files, removed };
  };
  const finished = (stem: string) => ({
    stem,
    pdf: new Blob([`${stem} pdf`]),
    text: new Blob([`${stem} text`]),
  });

  it('resolves to null when the visitor closes the picker', async () => {
    const picking = Promise.reject(new DOMException('closed', 'AbortError'));
    expect(await saveToFolder(picking, [finished('scan')], () => {})).toBeNull();
  });

  it('writes every file, never over one already there, and reports progress', async () => {
    const { folder, files } = makeFolder(['report-ocr.txt']);
    const progress: string[] = [];
    const saved = await saveToFolder(
      Promise.resolve(folder),
      [finished('report'), finished('other')],
      (done, total) => progress.push(`${done}/${total}`),
    );
    expect(saved).toEqual({ saved: [0, 1], written: 4, failed: null });
    expect(files.get('report-ocr.txt')).toBe('');
    expect(files.get('report (2)-ocr.pdf')).toBe('report pdf');
    expect(files.get('report (2)-ocr.txt')).toBe('report text');
    expect(files.get('other-ocr.pdf')).toBe('other pdf');
    expect(progress).toEqual(['1/4', '2/4', '3/4', '4/4']);
  });

  it("doesn't give a file a number that a file later in the batch is named with", async () => {
    const { folder, files } = makeFolder(['scan-ocr.pdf']);
    await saveToFolder(Promise.resolve(folder), [finished('scan'), finished('scan (2)')], () => {});
    expect(files.get('scan (3)-ocr.pdf')).toBe('scan pdf');
    expect(files.get('scan (2)-ocr.pdf')).toBe('scan (2) pdf');
  });

  it('writes names Chromium would refuse under names it takes', async () => {
    const { folder, files } = makeFolder([]);
    await saveToFolder(Promise.resolve(folder), [finished(' ~notes\u200f')], () => {});
    expect([...files.keys()]).toEqual(['_notes-ocr.pdf', '_notes-ocr.txt']);
  });

  it('stops at a file that cannot be written, keeping those before it and removing the empty one', async () => {
    const { folder, files, removed } = makeFolder([], 'b-ocr.txt');
    const saved = await saveToFolder(
      Promise.resolve(folder),
      [finished('a'), finished('b'), finished('c')],
      () => {},
    );
    expect(saved).toEqual({ saved: [0], written: 3, failed: 'b-ocr.txt' });
    expect(removed).toEqual(['b-ocr.txt']);
    expect([...files.keys()]).toEqual(['a-ocr.pdf', 'a-ocr.txt', 'b-ocr.pdf']);
  });
});
