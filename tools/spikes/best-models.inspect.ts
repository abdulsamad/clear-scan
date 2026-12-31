// What is inside each fast and best model: its parts, embedded settings, and how its weights are stored.
//   node tools/spikes/best-models.inspect.ts
// Checks every file against its pinned SHA-256 first.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import fast from '../../packages/core/src/langs/manifest.json' with { type: 'json' };
import best from './best-models.json' with { type: 'json' };
import { CONFIG, LSTM, parts } from './best-models.data.ts';

const cache = join(import.meta.dirname, '../../.cache');

/** Bytes per weight: about 1 for integer models, 4 or more for floating-point ones. */
function bytesPerWeight(lstm: Buffer): number {
  // Network header: type byte, name length + name, 2 flag bytes, flags, inputs, outputs, weight count.
  const nameLength = lstm.readUInt32LE(1);
  return lstm.length / lstm.readInt32LE(5 + nameLength + 2 + 12);
}

for (const [code, bestHash] of Object.entries(best.models)) {
  const fastHash = (fast.models as Record<string, { sha256: string }>)[code]?.sha256;
  for (const [name, path, hash] of [
    ['fast', join(cache, 'tessdata', fast.commit, `${code}.traineddata`), fastHash],
    ['best', join(cache, 'tessdata_best', best.commit, `${code}.traineddata`), bestHash],
  ] as const) {
    const data = readFileSync(path);
    if (createHash('sha256').update(data).digest('hex') !== hash) throw new Error(`${path}: wrong SHA-256`);
    const { found } = parts(data);
    console.log(
      JSON.stringify({
        code,
        name,
        bytes: data.length,
        gzipped: gzipSync(data, { level: 9 }).length,
        bytesPerWeight: Number(bytesPerWeight(found.get(LSTM) as Buffer).toFixed(2)),
        parts: Object.fromEntries([...found].map(([id, part]) => [id, part.length])),
        config: found.get(CONFIG)?.toString('utf8') ?? null,
      }),
    );
  }
}
