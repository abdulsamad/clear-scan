// Saved page results, so a job can resume after the tab closes (ADR 4).
//
// Results are stored in IndexedDB under a job key that changes whenever the output could change:
// the file's SHA-256, the languages and their model hashes, OCR options and the pipeline version.
// Anything unavailable (private browsing, quota, no IndexedDB) just disables resume.

import type { PageResult } from './pipeline';

// 2: deskew (ADR 6) - pages carry `skew`, layers differ. 3: steeply tilted pages that read as empty
// are read again straightened by a measured tilt (ADR 16). 4: form fields are not read (ADR 26).
// 5: sideways and upside-down pages are read turned (ADR 7) - pages carry `rotation`. 6: pages whose
// OCR repeats their visible text are kept as is (ADR 29). 7: right-to-left words in visual order (ADR 30).
// 8: Japanese and Traditional Chinese are read with their vertical models too (ADR 31). 9: scans are
// read at their own resolution, not always 300 dpi (ADR 38), and rows of small specks are no longer
// dropped as noise (ADR 40). 10: specks are cleaned from Tesseract's copy of the page, and ink is told
// from paper by Sauvola's method (ADR 52). 11: pages that read as next to nothing are read again for
// faint ink, pages of a few words are tried turned too, and pages carry `unreadInk` (ADR 57).
// 12: pages with missed lines are read again as one block, and "|" is never read (ADR 65).
// 13: pages carry their `doubtful` words (ADR 68).
// 14: pages with missed lines are read again with one grey for ink first, pages with many empty lines too (ADR 69).
// 15: Arabic, Persian and Urdu pages have Arabic punctuation (ADR 81).
/** Bump when a change to the pipeline would make previously saved page results differ. */
export const PIPELINE_VERSION = 15;
/** Saved results nobody came back for are deleted after this long. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Brand-neutral database name, so a rename never orphans saved work. */
const DB_NAME = 'ocr-jobs';

interface JobRecord {
  job: string;
  updatedAt: number;
  /** `PIPELINE_VERSION` when it was saved (ADR 47); missing for records saved before it was kept. */
  v?: number;
  /**
   * What an app needs to say which file stopped part-way (ADR 47): the file's name, its page count and
   * the languages it was read in. Optional: records saved before it was added have none.
   */
  name?: string;
  pages?: number;
  languages?: string[];
  /** Whether pages that already had real text were read again (`forceOcr`, part of the job key). */
  force?: boolean;
}
/** What `openPageStore` keeps with a job's saved pages, on this device only (ADR 47). */
export interface JobInfo {
  name?: string | undefined;
  pages: number;
  languages: readonly string[];
  force: boolean;
}
interface PageRecord extends PageResult {
  job: string;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Identifies a job: same key means saved results can be reused unchanged. */
export async function jobKey(
  file: Uint8Array,
  parts: { modelHashes: readonly string[]; forceOcr: boolean },
): Promise<string> {
  const fileHash = await sha256Hex(file);
  return sha256Hex(
    JSON.stringify({ v: PIPELINE_VERSION, file: fileHash, models: parts.modelHashes, force: parts.forceOcr }),
  );
}

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('jobs', { keyPath: 'job' });
      open.result.createObjectStore('pages', { keyPath: ['job', 'index'] });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

/**
 * Opens the database only if it exists, else `null`: listing saved work must not create an empty
 * database for a visitor who has never converted anything (ADR 47).
 */
function openExistingDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    // Only a database that doesn't exist yet gets here: aborting its creation leaves nothing behind.
    open.onupgradeneeded = () => open.transaction?.abort();
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => (open.error?.name === 'AbortError' ? resolve(null) : reject(open.error));
    open.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

const pagesOf = (job: string) => IDBKeyRange.bound([job, 0], [job, Number.MAX_SAFE_INTEGER]);

async function deleteJob(db: IDBDatabase, job: string): Promise<void> {
  const tx = db.transaction(['jobs', 'pages'], 'readwrite');
  tx.objectStore('jobs').delete(job);
  tx.objectStore('pages').delete(pagesOf(job));
  await done(tx);
}

async function purgeExpired(db: IDBDatabase): Promise<void> {
  const jobs = (await request(db.transaction('jobs').objectStore('jobs').getAll())) as JobRecord[];
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const { job, updatedAt } of jobs) if (updatedAt < cutoff) await deleteJob(db, job);
}

/** The record for a job as of now. Fields the caller doesn't know are left out, not stored empty. */
function jobRecord(job: string, info?: JobInfo): JobRecord {
  const record: JobRecord = { job, updatedAt: Date.now(), v: PIPELINE_VERSION };
  if (info?.name) record.name = info.name;
  if (info) {
    record.pages = info.pages;
    record.languages = [...info.languages];
    record.force = info.force;
  }
  return record;
}

export interface PageStore {
  /** Every page result saved for this job so far. */
  saved(): Promise<PageResult[]>;
  /** Save one page's result (failures are swallowed: resume is best effort). */
  save(result: PageResult): Promise<void>;
  close(): void;
}

/** Opens the store for a job, or `null` when the browser can't store anything. */
export async function openPageStore(job: string, info?: JobInfo): Promise<PageStore | null> {
  let db: IDBDatabase;
  try {
    if (!('indexedDB' in globalThis)) return null;
    db = await openDatabase();
    await purgeExpired(db);
  } catch {
    return null;
  }
  let disabled = false;
  return {
    async saved() {
      try {
        const records = (await request(
          db.transaction('pages').objectStore('pages').getAll(pagesOf(job)),
        )) as PageRecord[];
        return records.map(({ job: _job, ...result }) => result);
      } catch {
        return [];
      }
    },
    async save(result) {
      if (disabled) return;
      try {
        const tx = db.transaction(['jobs', 'pages'], 'readwrite');
        tx.objectStore('pages').put({ ...result, job } satisfies PageRecord);
        tx.objectStore('jobs').put(jobRecord(job, info));
        await done(tx);
      } catch {
        disabled = true; // quota exceeded or storage gone: carry on without resume
      }
    },
    close() {
      db.close();
    },
  };
}

/** Delete a job's saved results (after the user has their file). */
export async function forgetJob(job: string): Promise<void> {
  try {
    const db = await openDatabase();
    await deleteJob(db, job);
    db.close();
  } catch {
    // nothing to clean up
  }
}

/** A job with pages saved on this device that was never downloaded (ADR 47). */
export interface UnfinishedJob {
  /** Pass to `forgetJob` to delete its saved pages. */
  key: string;
  /** The file's name; missing for work saved before names were kept. */
  name?: string;
  pagesSaved: number;
  /** The file's page count; missing for work saved before it was kept. */
  pages?: number;
  /** Language codes it was read in; missing for work saved before they were kept. */
  languages?: string[];
  /** Whether it was read with pages that have real text read again; missing as `languages` is. */
  force?: boolean;
  updatedAt: number;
}

/**
 * Every job with saved pages, newest first, so an app can remind the visitor of unfinished work. Expired
 * ones are purged first, as `openPageStore` does. Best effort like the rest of the store: when
 * IndexedDB is missing, blocked or fails, the answer is none.
 */
export async function unfinishedJobs(): Promise<UnfinishedJob[]> {
  let db: IDBDatabase | undefined;
  try {
    if (!('indexedDB' in globalThis)) return [];
    db = (await openExistingDatabase()) ?? undefined;
    if (!db) return [];
    await purgeExpired(db);
    const records = (await request(db.transaction('jobs').objectStore('jobs').getAll())) as JobRecord[];
    // All the counts in one transaction, started together (it ends when no request is waiting).
    const pages = db.transaction('pages').objectStore('pages');
    const counts = await Promise.all(records.map(({ job }) => request(pages.count(pagesOf(job)))));
    const unfinished: UnfinishedJob[] = [];
    for (const [i, record] of records.entries()) {
      const pagesSaved = counts[i] ?? 0;
      // Nothing left to continue from, or saved under another pipeline version (or before versions were
      // kept): the version is part of the job key, so listing it would promise a resume that can't happen.
      if (!pagesSaved || record.v !== PIPELINE_VERSION) continue;
      const job: UnfinishedJob = { key: record.job, pagesSaved, updatedAt: record.updatedAt };
      // Any version of the site may have written the record: only fields of the expected shape are used.
      const { name, pages: total, languages, force } = record;
      if (typeof name === 'string' && name) job.name = name;
      if (typeof total === 'number' && Number.isInteger(total) && total > 0) job.pages = total;
      if (Array.isArray(languages) && languages.every((code) => typeof code === 'string'))
        job.languages = languages;
      if (typeof force === 'boolean') job.force = force;
      unfinished.push(job);
    }
    return unfinished.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  } finally {
    db?.close();
  }
}
