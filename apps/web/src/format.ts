export function formatSize(bytes: number): string {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/**
 * "tilted 2.1°", for a page whose text was tilted and read from a straightened copy (ADR 6). A
 * no-break space keeps it on one line in narrow layouts.
 */
export const formatTilt = (skew: number) => `tilted ${Math.abs(skew).toFixed(1)}°`;

/** How a page read in a quarter turn (ADR 7) was turned: degrees clockwise, 90, 180 or 270. */
export const formatTurn = (rotation: number) => (rotation === 180 ? 'upside down' : 'sideways');

export const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** A short list of page numbers: "3, 7 and 12", or "3, 7, 12, 19, 20 and 4 more". */
export function pageList(pages: readonly number[], shown = 5): string {
  const head = pages.slice(0, shown).map((n) => n.toLocaleString());
  const rest = pages.length - head.length;
  if (rest > 0) return `${head.join(', ')} and ${rest} more`;
  if (head.length < 2) return head.join('');
  return `${head.slice(0, -1).join(', ')} and ${head.at(-1)}`;
}
