// Saving a batch of finished files in one go: as one ZIP, or straight into a folder the visitor picks
// (ADR 45). Loaded when the visitor clicks, not with the page. The ZIP library is loaded only once a ZIP
// is made. Nothing here is sent anywhere.

import { outputName } from './download';

/** One finished file's outputs: `stem` is the input's name without ".pdf". */
export interface Finished {
  stem: string;
  pdf: Blob;
  text: Blob;
}

// --- Names -----------------------------------------------------------------------------------------

/** Characters that systems disagree on in a file name (a path separator would make a folder in a ZIP). */
const UNSAFE_IN_NAME = /[\\/:*?"<>|\u0000-\u001f]/g;

/** A file name's stem made safe for a ZIP entry and for a folder on any system. */
export const safeStem = (stem: string) => stem.replace(UNSAFE_IN_NAME, '_');

/**
 * A stem as Chromium accepts it in a folder (`getFileHandle` refuses the rest with a TypeError, which
 * would end a folder save): also no `~`, no invisible format characters (such as the zero-width
 * non-joiner of Persian names, or direction marks), and no space at the start.
 */
export const folderStem = (stem: string) =>
  safeStem(stem)
    .replace(/[\p{Cf}]/gu, '')
    .replace(/[~\u007f-\u009f]/g, '_')
    .replace(/^\s+/u, '');

/**
 * Make each stem different from the others, as a file manager does: "scan", "scan" and "Scan" become
 * "scan", "scan (2)", "Scan (3)". Compared without regard to case, as Windows and macOS do. A stem
 * keeps its own name wherever it comes in the list: numbers skip every stem as given, so "scan",
 * "scan", "scan (2)" become "scan", "scan (3)", "scan (2)".
 */
export function uniqueStems(stems: readonly string[]): string[] {
  const given = new Set(stems.map((stem) => stem.toLowerCase()));
  const used = new Set<string>();
  return stems.map((stem) => {
    let candidate = stem;
    if (used.has(candidate.toLowerCase())) {
      let n = 2;
      do candidate = `${stem} (${n++})`;
      while (used.has(candidate.toLowerCase()) || given.has(candidate.toLowerCase()));
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * The first stem free in a folder: "scan", else "scan (2)", "scan (3)"... A stem is free when none of
 * its two files exists, so a file's PDF and text always carry the same number. Never one that is
 * there: saving must not overwrite what the visitor already has.
 */
export async function freeStem(stem: string, exists: (name: string) => Promise<boolean>): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? stem : `${stem} (${n})`;
    if (!(await exists(outputName(candidate, 'pdf'))) && !(await exists(outputName(candidate, 'txt'))))
      return candidate;
  }
}

// --- ZIP -------------------------------------------------------------------------------------------

export interface ZipEntry {
  name: string;
  blob: Blob;
  /** Text is deflated; a PDF is already compressed, so it is stored as it is. */
  deflate: boolean;
}

/** The files of a ZIP: each finished file's PDF and text, under names that are all different. */
export function zipEntries(files: readonly Finished[]): ZipEntry[] {
  const stems = uniqueStems(files.map((file) => safeStem(file.stem)));
  return files.flatMap((file, i) => {
    const stem = stems[i] ?? file.stem;
    return [
      { name: outputName(stem, 'pdf'), blob: file.pdf, deflate: false },
      { name: outputName(stem, 'txt'), blob: file.text, deflate: true },
    ];
  });
}

/** A ZIP without ZIP64 holds at most 65,535 files and just under 4 GiB (ADR 45). */
export const MAX_ZIP_ENTRIES = 65_535;
/** Under 4 GiB by a margin for the entries' headers and any text that deflates larger than it was. */
export const MAX_ZIP_BYTES = 0xffffffff - 64 * 1024 * 1024;

/** Room a ZIP entry takes beyond its data: local header, data descriptor and central directory record. */
const entryOverhead = (name: string) => 30 + 16 + 46 + 2 * new TextEncoder().encode(name).length;

/** Why these entries can't go into one ZIP, or null when they can. */
export function zipLimit(entries: readonly Pick<ZipEntry, 'name' | 'blob'>[]): 'entries' | 'size' | null {
  if (entries.length > MAX_ZIP_ENTRIES) return 'entries';
  const bytes = entries.reduce((sum, { name, blob }) => sum + blob.size + entryOverhead(name), 22);
  return bytes > MAX_ZIP_BYTES ? 'size' : null;
}

/** Output reaches the browser as Blob parts in pieces this big, so a large ZIP is not one big buffer. */
const FLUSH_BYTES = 8 * 1024 * 1024;
/** Work longer than this (ms) in one go hands the page back, so it stays responsive while zipping. */
const SLICE_MS = 16;

/** Hand the page back. A message, not a timer: timers are throttled in a hidden tab. */
function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/**
 * Build the ZIP as a stream: each Blob is read in chunks and pushed through, and the output is
 * gathered into Blob parts, so neither a file nor the ZIP sits in memory whole. `onProgress` gets the
 * share of input read, 0-1.
 */
export async function makeZip(
  entries: readonly ZipEntry[],
  onProgress: (fraction: number) => void,
): Promise<Blob> {
  // Only a ZIP needs the library, so it is fetched now, not with the page.
  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate');
  const total = entries.reduce((sum, { blob }) => sum + blob.size, 0) || 1;
  const parts: Blob[] = [];
  let pending: Uint8Array<ArrayBuffer>[] = [];
  let pendingBytes = 0;
  let failure: unknown = null;
  const flush = () => {
    if (pending.length) parts.push(new Blob(pending));
    pending = [];
    pendingBytes = 0;
  };
  // fflate calls back as it goes: synchronously from push() for these two kinds of file.
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      failure ??= error;
      return;
    }
    pending.push(chunk as Uint8Array<ArrayBuffer>);
    pendingBytes += chunk.length;
    if (final || pendingBytes >= FLUSH_BYTES) flush();
  });

  let read = 0;
  let sliceStart = performance.now();
  for (const { name, blob, deflate } of entries) {
    const file = deflate ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(file);
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        file.push(value);
        if (failure) throw failure;
        read += value.length;
        onProgress(Math.min(1, read / total));
        if (performance.now() - sliceStart > SLICE_MS) {
          await yieldToPage();
          sliceStart = performance.now();
        }
      }
      file.push(new Uint8Array(0), true);
      if (failure) throw failure;
    } catch (error) {
      void reader.cancel().catch(() => {});
      zip.terminate();
      throw error;
    }
  }
  zip.end();
  if (failure) throw failure;
  flush();
  return new Blob(parts, { type: 'application/zip' });
}

// --- A folder --------------------------------------------------------------------------------------

// The File System Access API (Chrome, Edge) is not in TypeScript's DOM types: only what is used here.
interface FolderFile {
  createWritable(): Promise<WritableStream<Uint8Array>>;
}
interface Folder {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FolderFile>;
  removeEntry(name: string): Promise<void>;
}

const isDomError = (error: unknown, name: string) => error instanceof DOMException && error.name === name;

/** Does the folder already hold a file or folder with this name? */
async function exists(folder: Folder, name: string): Promise<boolean> {
  try {
    await folder.getFileHandle(name); // without `create`: this must never make or change a file
    return true;
  } catch (error) {
    if (isDomError(error, 'NotFoundError')) return false;
    if (isDomError(error, 'TypeMismatchError')) return true; // a folder of that name
    throw error;
  }
}

export interface FolderSaved {
  /** Index in `files` of each file whose PDF and text were both written. */
  saved: number[];
  /** How many files were written in all. */
  written: number;
  /** The name of the file that could not be written, which ended the save; null if none. */
  failed: string | null;
}

/**
 * Write each finished file's PDF and text into the folder `picking` resolves to (main.ts asks for it
 * before loading this module), never over a file that is already there: the next free name is used,
 * "scan (2)-ocr.pdf". Resolves to null if the visitor closed the picker. A file that can't be written
 * ends the save: those before it stay. Rejects if the folder can't be picked at all (blocked, or no
 * permission).
 */
export async function saveToFolder(
  picking: Promise<unknown>,
  files: readonly Finished[],
  onProgress: (written: number, total: number) => void,
): Promise<FolderSaved | null> {
  let folder: Folder;
  try {
    folder = (await picking) as Folder;
  } catch (error) {
    if (isDomError(error, 'AbortError')) return null;
    throw error;
  }
  const total = files.length * 2;
  const stems = uniqueStems(files.map((file) => folderStem(file.stem)));
  /** The names files later in the batch will take: a number found free here must not be theirs. */
  const later = (from: number) =>
    new Set(
      stems
        .slice(from)
        .flatMap((stem) => [outputName(stem, 'pdf'), outputName(stem, 'txt')].map((n) => n.toLowerCase())),
    );
  const result: FolderSaved = { saved: [], written: 0, failed: null };
  for (const [i, file] of files.entries()) {
    let name = outputName(stems[i] ?? file.stem, 'pdf');
    try {
      const reserved = later(i + 1);
      const stem = await freeStem(
        stems[i] ?? file.stem,
        async (n) => reserved.has(n.toLowerCase()) || (await exists(folder, n)),
      );
      for (const [blob, extension] of [
        [file.pdf, 'pdf'],
        [file.text, 'txt'],
      ] as const) {
        name = outputName(stem, extension);
        const handle = await folder.getFileHandle(name, { create: true });
        try {
          // pipeTo closes the file when done, and discards what it wrote if the copy fails.
          await blob.stream().pipeTo(await handle.createWritable());
        } catch (error) {
          // Creating the handle already made an empty file; freeStem made sure nothing was there
          // before, so removing it takes nothing of the visitor's (best effort).
          await folder.removeEntry(name).catch(() => {});
          throw error;
        }
        result.written++;
        onProgress(result.written, total);
      }
      result.saved.push(i);
    } catch {
      result.failed = name;
      break;
    }
  }
  return result;
}
