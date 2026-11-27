// Spike: can page results be saved to IndexedDB as they finish, cheaply enough to enable resume?

interface PageRow {
  file: string;
  index: number;
  text: string;
  layerPdf: Uint8Array;
  confidence: number;
}

const DB = 'spike-ocr-results';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pages', { keyPath: ['file', 'index'] });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

window.spike = {
  async run(pages: number, layerBytes: number, textChars: number) {
    await new Promise<void>((resolve) => {
      const del = indexedDB.deleteDatabase(DB);
      del.onsuccess = del.onerror = del.onblocked = () => resolve();
    });
    // Firefox shows a permission prompt for persist(), so it may never settle: never block on it.
    const persisted = await Promise.race([
      navigator.storage?.persist?.().catch(() => false) ?? Promise.resolve(false),
      new Promise<'no answer (prompt pending)'>((r) =>
        setTimeout(() => r('no answer (prompt pending)'), 2000),
      ),
    ]);
    const db = await open();
    const layer = new Uint8Array(layerBytes);
    crypto.getRandomValues(layer.subarray(0, Math.min(layer.length, 65536)));
    const text = 'x'.repeat(textChars);

    // One transaction per page, as the pipeline would do when each page finishes.
    const times: number[] = [];
    const started = performance.now();
    for (let index = 0; index < pages; index++) {
      const t0 = performance.now();
      const tx = db.transaction('pages', 'readwrite');
      tx.objectStore('pages').put({
        file: 'f',
        index,
        text,
        layerPdf: layer.slice(),
        confidence: 80,
      } satisfies PageRow);
      await done(tx);
      times.push(performance.now() - t0);
    }
    const writeTotal = performance.now() - started;

    const t1 = performance.now();
    const all = await new Promise<PageRow[]>((resolve, reject) => {
      const request = db.transaction('pages').objectStore('pages').getAll();
      request.onsuccess = () => resolve(request.result as PageRow[]);
      request.onerror = () => reject(request.error);
    });
    const readTotal = performance.now() - t1;
    const estimate = await navigator.storage?.estimate?.();
    db.close();
    indexedDB.deleteDatabase(DB);

    times.sort((a, b) => a - b);
    return {
      pages,
      persisted,
      writeTotalMs: Math.round(writeTotal),
      writeAvgMs: +(writeTotal / pages).toFixed(2),
      writeP95Ms: +(times[Math.floor(pages * 0.95)] ?? 0).toFixed(2),
      readAllMs: Math.round(readTotal),
      readBackOk: all.length === pages && all.every((r) => r.layerPdf.length === layerBytes),
      usageMb: estimate?.usage ? +(estimate.usage / 1e6).toFixed(1) : null,
      quotaMb: estimate?.quota ? Math.round(estimate.quota / 1e6) : null,
    };
  },
};

export {};
