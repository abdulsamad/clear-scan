import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ByteProgress, DownloadError, fetchBytes } from '../src/download';
import { coreScriptUrl } from '../src/engine/tesseract';

/** A response whose body arrives in the given chunks, one per microtask turn. */
function chunkedResponse(chunks: number[], headers: Record<string, string> = {}): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const size = chunks[i++];
      if (size === undefined) controller.close();
      else controller.enqueue(new Uint8Array(size).fill(i));
    },
  });
  return new Response(body, { headers });
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchBytes', () => {
  it('returns the whole body and reports progress up to an exact total', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => chunkedResponse([3, 4, 5])),
    );
    const seen: ByteProgress[] = [];
    const bytes = await fetchBytes('https://x.test/a', 10, (p) => seen.push(p));
    expect(bytes).toHaveLength(12);
    expect(Array.from(bytes.slice(0, 4))).toEqual([1, 1, 1, 2]);
    // Starts at the expected size, grows when the body turns out larger, ends exact.
    expect(seen[0]).toEqual({ loaded: 0, total: 10 });
    expect(seen.map((p) => p.loaded)).toEqual([...seen.map((p) => p.loaded)].sort((a, b) => a - b));
    expect(seen.at(-1)).toEqual({ loaded: 12, total: 12 });
  });

  it('shares one transfer between concurrent callers, and both see progress', async () => {
    const fetch = vi.fn(async () => chunkedResponse([5, 5]));
    vi.stubGlobal('fetch', fetch);
    const preload: ByteProgress[] = [];
    const job: ByteProgress[] = [];
    const [a, b] = await Promise.all([
      fetchBytes('https://x.test/shared', 10, (p) => preload.push(p)),
      fetchBytes('https://x.test/shared', 10, (p) => job.push(p)),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(preload.at(-1)).toEqual({ loaded: 10, total: 10 });
    expect(job.at(-1)).toEqual({ loaded: 10, total: 10 });
  });

  it('starts a new transfer once the previous one has finished', async () => {
    const fetch = vi.fn(async () => chunkedResponse([1]));
    vi.stubGlobal('fetch', fetch);
    await fetchBytes('https://x.test/again', 1);
    await fetchBytes('https://x.test/again', 1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('uses Content-Length when no size is known, unless the body is compressed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => chunkedResponse([2, 2], { 'content-length': '4' })),
    );
    const plain: ByteProgress[] = [];
    await fetchBytes('https://x.test/plain', 0, (p) => plain.push(p));
    expect(plain[1]).toEqual({ loaded: 2, total: 4 });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => chunkedResponse([2, 2], { 'content-length': '3', 'content-encoding': 'br' })),
    );
    const compressed: ByteProgress[] = [];
    await fetchBytes('https://x.test/br', 0, (p) => compressed.push(p));
    expect(compressed[1]).toEqual({ loaded: 2, total: 2 }); // ignores the compressed length
  });

  it('rejects HTTP errors, and a failed transfer is not reused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 })),
    );
    await expect(fetchBytes('https://x.test/missing', 1)).rejects.toBeInstanceOf(DownloadError);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => chunkedResponse([1])),
    );
    await expect(fetchBytes('https://x.test/missing', 1)).resolves.toHaveLength(1);
  });
});

describe('coreScriptUrl', () => {
  it('picks one LSTM-only build from a folder, and keeps an explicit file as is', () => {
    expect(coreScriptUrl('/lib/core/')).toMatch(
      /^\/lib\/core\/tesseract-core-(relaxedsimd-lstm|simd-lstm|lstm)\.wasm\.js$/,
    );
    expect(coreScriptUrl('/lib/core')).toMatch(/^\/lib\/core\/tesseract-core-/);
    expect(coreScriptUrl('/lib/core/tesseract-core-lstm.wasm.js')).toBe(
      '/lib/core/tesseract-core-lstm.wasm.js',
    );
  });
});
