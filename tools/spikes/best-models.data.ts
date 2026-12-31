// Reading and rewriting .traineddata files, for the best-models spike.
// Layout: int32 part count, int64 offset of each part (-1 if absent), then the parts.

export const CONFIG = 0;
export const LSTM = 17;

export function parts(data: Buffer): { count: number; found: Map<number, Buffer> } {
  const count = data.readInt32LE(0);
  const offsets = Array.from({ length: count }, (_, i) => Number(data.readBigInt64LE(4 + 8 * i)));
  const found = new Map<number, Buffer>();
  for (const [i, start] of offsets.entries()) {
    if (start < 0) continue;
    const end = offsets.slice(i + 1).find((offset) => offset >= 0) ?? data.length;
    found.set(i, data.subarray(start, end));
  }
  return { count, found };
}

/** `data` with the embedded settings of `other` (or none, if it has none) in place of its own. */
export function withSettingsOf(data: Buffer, other: Buffer): Buffer {
  const { count, found } = parts(data);
  const settings = parts(other).found.get(CONFIG);
  if (settings) found.set(CONFIG, settings);
  else found.delete(CONFIG);
  const header = Buffer.alloc(4 + 8 * count);
  header.writeInt32LE(count, 0);
  const body: Buffer[] = [];
  let offset = header.length;
  for (let i = 0; i < count; i++) {
    const part = found.get(i);
    header.writeBigInt64LE(BigInt(part ? offset : -1), 4 + 8 * i);
    if (!part) continue;
    body.push(part);
    offset += part.length;
  }
  return Buffer.concat([header, ...body]);
}
