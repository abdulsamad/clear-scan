import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Save a spike's measurements as JSON next to the spikes (evidence for the ADRs). */
export function record(name: string, browser: string, data: unknown): void {
  const dir = join(import.meta.dirname, 'results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}-${browser}.json`), `${JSON.stringify(data, null, 2)}\n`);
  console.log(name, browser, JSON.stringify(data));
}
