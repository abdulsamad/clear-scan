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
// dropped as noise (ADR 40).
/** Bump when a change to the pipeline would make previously saved page results differ. */
export const PIPELINE_VERSION = 9;
/** Saved results nobody came back for are deleted after this long. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Brand-neutral database name, so a rename never orphans saved work. */
const DB_NAME = 'ocr-jobs';

interface JobRecord {
  job: string;
  updatedAt: number;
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

export interface PageStore {
  /** Every page result saved for this job so far. */
  saved(): Promise<PageResult[]>;
  /** Save one page's result (failures are swallowed: resume is best effort). */
  save(result: PageResult): Promise<void>;
  close(): void;
}

/** Opens the store for a job, or `null` when the browser can't store anything. */
export async function openPageStore(job: string): Promise<PageStore | null> {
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
        tx.objectStore('jobs').put({ job, updatedAt: Date.now() } satisfies JobRecord);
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
