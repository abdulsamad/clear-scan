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

/**
 * A short list of page numbers as parts: each shown page number, and the words between them. "3, 7 and
 * 12" is `[3, ', ', 7, ' and ', 12]`; "3, 7, 12, 19, 20 and 4 more" ends in the text `' and 4 more'`.
 * For a list whose numbers are drawn as buttons (ADR 44); `pageList` is the same list as plain text.
 */
export function pageListParts(pages: readonly number[], shown = 5): (number | string)[] {
  const head = pages.slice(0, shown);
  const rest = pages.length - head.length;
  const parts: (number | string)[] = [];
  for (const [i, page] of head.entries()) {
    if (i > 0) parts.push(i === head.length - 1 && rest === 0 ? ' and ' : ', ');
    parts.push(page);
  }
  if (rest > 0) parts.push(` and ${rest} more`);
  return parts;
}

/** A short list of page numbers: "3, 7 and 12", or "3, 7, 12, 19, 20 and 4 more". */
export function pageList(pages: readonly number[], shown = 5): string {
  return pageListParts(pages, shown)
    .map((part) => (typeof part === 'number' ? part.toLocaleString() : part))
    .join('');
}
