// Downloads with byte progress, shared between callers.
//
// The page preloads the OCR engine while idle, and a job may start before that preload finishes.
// Both ask for the same URLs; sharing one transfer per URL means nothing is downloaded twice and
// the job's progress picks up where the preload has got to.

/** Bytes received and expected so far. */
export interface ByteProgress {
  loaded: number;
  total: number;
}

interface Transfer extends ByteProgress {
  result: Promise<Uint8Array>;
  listeners: Set<() => void>;
}

const transfers = new Map<string, Transfer>();

export class DownloadError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`Download failed (HTTP ${status}): ${url}`);
    this.name = 'DownloadError';
  }
}

/**
 * Fetch `url` to completion and return its bytes, calling `onBytes` as data arrives. Concurrent
 * calls for the same URL share one transfer. `expectedBytes` sizes the progress: compressed
 * responses carry no usable Content-Length (it counts compressed bytes, the body yields
 * decompressed ones), so callers pass the known size; it is raised if the body turns out larger.
 */
export function fetchBytes(
  url: string,
  expectedBytes: number,
  onBytes?: (progress: ByteProgress) => void,
): Promise<Uint8Array> {
  let transfer = transfers.get(url);
  if (!transfer) {
    transfer = start(url, expectedBytes);
    transfers.set(url, transfer);
    const forget = () => transfers.delete(url);
    transfer.result.then(forget, forget);
  }
  if (onBytes) {
    const current = transfer;
    const listener = () => onBytes({ loaded: current.loaded, total: current.total });
    current.listeners.add(listener);
    listener();
    const stop = () => current.listeners.delete(listener);
    current.result.then(stop, stop);
  }
  return transfer.result;
}

function start(url: string, expectedBytes: number): Transfer {
  const transfer: Transfer = {
    loaded: 0,
    total: expectedBytes,
    listeners: new Set(),
    result: Promise.resolve(new Uint8Array()),
  };
  const notify = () => {
    for (const listener of transfer.listeners) listener();
  };
  transfer.result = (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new DownloadError(url, response.status);
    const length = Number(response.headers.get('content-length'));
    if (!transfer.total && length > 0 && !response.headers.get('content-encoding')) transfer.total = length;
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      transfer.loaded = transfer.total = bytes.length;
      notify();
      return bytes;
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      chunks.push(read.value);
      transfer.loaded += read.value.length;
      transfer.total = Math.max(transfer.total, transfer.loaded);
      notify();
    }
    transfer.total = transfer.loaded; // exact now; lets callers reach 100%
    notify();
    const bytes = new Uint8Array(transfer.loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  })();
  return transfer;
}
