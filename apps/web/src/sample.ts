// Which pages to try OCR on before converting a whole file.

/** Each tried page takes a second or two; a handful is enough to judge a file. */
export const MAX_SAMPLE_PAGES = 5;

/**
 * Pages ticked by default (0-based, ascending): three spread through the file - the second page
 * (the first is often a cover or blank), the middle and the second-to-last. Short files: all pages,
 * or pages 2-4 of four.
 */
export function defaultSamplePages(count: number): number[] {
  if (count <= 3) return Array.from({ length: Math.max(0, count) }, (_, i) => i);
  if (count === 4) return [1, 2, 3];
  return [...new Set([1, Math.floor(count / 2), count - 2])].sort((a, b) => a - b);
}
