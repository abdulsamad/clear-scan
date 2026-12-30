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
  /** Tesseract language of the text (and the model used to read it). */
  language: string;
  /** Page count, if different from PAGES_PER_CATEGORY. */
  pages?: number;
  /** Written without spaces between words (Chinese): there is no word error rate to measure. */
  unspaced?: true;
  /**
   * Lit like a phone photo of a page: light falling off across it, a soft shadow over one corner, a
   * warm tint and sensor grain (random per page, seeded).
   */
  photo?: true;
  /** Black and white only, as a scanner's 1-bit mode saves it (after noise: specks stay black). */
  bitonal?: true;
  /** Grey of the print, 0 (black) to 255; 20 when not given. A light grey is faint print (ADR 57). */
  ink?: number;
  /** Only the first N words of the page's text are set: a title page, a divider, a short note. */
  words?: number;
  /**
   * Scanned sideways or upside down: the image is turned 90, 180 and 270 degrees counter-clockwise in
   * turn, with no /Rotate to put it right (ADR 7, 57).
   */
  turned?: true;
  /** Made-up entries of a register instead of prose: labels, numbers, codes, e-mails (register.ts). */
  register?: true;
  /**
   * Every second page moved while it was scanned: the left of it is doubled sideways, unevenly, as a
   * sheet that doesn't lie still leaves it. Holes are punched in the margin.
   */
  smeared?: true;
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
  language: 'eng',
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
  // Added in corpus v1.1 (additive: earlier categories and their files are unchanged).
  {
    ...base,
    id: 'french',
    description: 'French text (Hugo), 200 dpi scan',
    dpi: 200,
    language: 'fra',
    pages: 12,
  },
  {
    ...base,
    id: 'german',
    description: 'German text (Kafka), 200 dpi scan',
    dpi: 200,
    language: 'deu',
    pages: 12,
  },
  {
    ...base,
    id: 'spanish',
    description: 'Spanish text (Cervantes), 200 dpi scan',
    dpi: 200,
    language: 'spa',
    pages: 12,
  },
  {
    ...base,
    id: 'portuguese',
    description: 'Portuguese text (Machado de Assis), 200 dpi scan',
    dpi: 200,
    language: 'por',
    pages: 12,
  },
  // Added in corpus v1.2 (additive, as v1.1). Each script is set at a usual body size for its print
  // (ADR 51): Devanagari 12 pt, Arabic Naskh and Urdu Nastaliq 14 pt, Chinese 10.5 pt (wuhao).
  {
    ...base,
    id: 'hindi',
    description: 'Hindi text (Premchand), 200 dpi scan',
    dpi: 200,
    fontPt: 12,
    language: 'hin',
    pages: 12,
  },
  {
    ...base,
    id: 'urdu',
    description: 'Urdu text in Nastaliq (Nazir Ahmad), 200 dpi scan',
    dpi: 200,
    fontPt: 14,
    language: 'urd',
    pages: 12,
  },
  {
    ...base,
    id: 'arabic',
    description: 'Arabic text (al-Manfaluti), 200 dpi scan',
    dpi: 200,
    fontPt: 14,
    language: 'ara',
    pages: 12,
  },
  {
    ...base,
    id: 'chinese',
    description: 'Simplified Chinese text (Lu Xun), 200 dpi scan',
    dpi: 200,
    fontPt: 10.5,
    language: 'chi_sim',
    pages: 12,
    unspaced: true,
  },
  // Added in corpus v1.3 (additive, as v1.1; ADR 52).
  {
    ...base,
    id: 'photo',
    description: 'Phone photo: uneven light, a soft shadow, sensor noise',
    dpi: 200,
    noise: 0,
    blur: 0.6,
    encoding: 0.8,
    pages: 20,
    photo: true,
  },
  {
    ...base,
    id: 'bitonal',
    description: 'Black-and-white scan: 8 pt text, 200 dpi, 1 bit',
    dpi: 200,
    fontPt: 8,
    encoding: 'png',
    pages: 20,
    bitonal: true,
  },
  // Added in corpus v1.4 (additive, as v1.1; ADR 57).
  {
    ...base,
    id: 'faint',
    description: 'Faint print: light grey ink on white, 200 dpi scan',
    dpi: 200,
    pages: 12,
    ink: 200,
  },
  {
    ...base,
    id: 'turned-short',
    description: 'Short pages (12 words) scanned sideways or upside down, no /Rotate',
    dpi: 200,
    fontPt: 16,
    pages: 12,
    words: 12,
    turned: true,
  },
  {
    ...base,
    id: 'register',
    description: 'Register entries (codes, e-mails) in 7 pt, every second page smeared, 220 dpi scan',
    dpi: 220,
    fontPt: 7,
    noise: 0,
    blur: 0.8,
    encoding: 0.6,
    pages: 12,
    register: true,
    smeared: true,
  },
  {
    ...base,
    id: 'register-columns',
    description: 'The same register entries in two columns',
    dpi: 220,
    fontPt: 7,
    noise: 0,
    blur: 0.8,
    encoding: 0.6,
    columns: 2,
    pages: 12,
    register: true,
    smeared: true,
  },
];
