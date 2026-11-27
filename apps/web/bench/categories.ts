// Benchmark corpus v1 definition. Changing anything here requires a new corpus version.

export interface Category {
  id: string;
  description: string;
  /** Scan resolution the page image is rendered at. */
  dpi: number;
  /** Body font size in points. */
  fontPt: number;
  columns: 1 | 2;
  /** Salt-and-pepper noise: fraction of pixels flipped to black or white. */
  noise: number;
  /** Gaussian blur radius in image pixels. */
  blur: number;
  /** JPEG quality (0-1), or 'png' for lossless. */
  encoding: number | 'png';
  /** Maximum absolute skew in degrees (random per page, seeded). */
  skew: number;
  /** Cycle /Rotate through 90, 180, 270 (content pre-rotated so pages display upright). */
  rotate: boolean;
}

export const CORPUS_VERSION = 1;
export const PAGES_PER_CATEGORY = 40;
/** The first N pages of each category form the quick set used on every pull request. */
export const PR_PAGES_PER_CATEGORY = 4;

const base = {
  fontPt: 11,
  columns: 1,
  noise: 0.003,
  blur: 0,
  encoding: 0.85,
  skew: 0,
  rotate: false,
} as const;

export const CATEGORIES: Category[] = [
  { ...base, id: 'clean', description: 'Clean 300 dpi, lossless', dpi: 300, noise: 0, encoding: 'png' },
  { ...base, id: 'scan-200', description: 'Typical office scan: 200 dpi JPEG, light noise', dpi: 200 },
  {
    ...base,
    id: 'lowres-150',
    description: 'Low resolution: 150 dpi, slight blur, JPEG q75',
    dpi: 150,
    blur: 0.6,
    encoding: 0.75,
  },
  {
    ...base,
    id: 'noisy',
    description: 'Heavy noise: 2% salt-and-pepper, blur',
    dpi: 200,
    noise: 0.02,
    blur: 0.5,
    encoding: 0.8,
  },
  { ...base, id: 'skewed', description: 'Crooked scan: up to 3 degrees of skew', dpi: 200, skew: 3 },
  { ...base, id: 'small-print', description: 'Small print: 8 pt text at 200 dpi', dpi: 200, fontPt: 8 },
  {
    ...base,
    id: 'two-column',
    description: 'Two-column layout (reading order)',
    dpi: 200,
    columns: 2,
    fontPt: 10,
  },
  { ...base, id: 'rotated', description: 'Pages stored with /Rotate 90/180/270', dpi: 200, rotate: true },
];
