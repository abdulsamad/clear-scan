// The copy of a page Tesseract reads, cleaned of marks the scanning added (ADR 52).
//
// Scans carry specks: dust, toner, paper grain, the noise of a photocopy of a photocopy. Tesseract
// takes them for text: a speck becomes a stray character, or, on a speckled page, its layout analysis
// splits the text into fragments and drops whole lines (real typewritten reports read at 17% errors
// before, 8% after). Black-and-white (1-bit) scans also break faint strokes into pieces that it reads
// as several marks or none; a grey scan keeps faint ink as light grey, which Tesseract still reads.
//
// So ink blobs too small to be print are painted over with the paper beside them, and on
// black-and-white pages small gaps in strokes are closed. Too small is judged by the text's own
// strokes near the text (the dot of an i is part of it) and by the dpi away from it. Only Tesseract's
// copy changes: the page in the output PDF keeps its own pixels. (Uneven light, as in a photo of a
// page, is Tesseract's own to handle: it is set to tell ink from the paper around it, in
// engine/tesseract.ts.)
//
// The same blobs also say whether a page that read as empty has writing on it at all (ADR 57):
// `marksOfWriting` counts those the size of letters and words.

import type { PixelImage } from './skew';

/**
 * Ink blobs of at most this many pixels at 200 dpi are specks (scaled by area at other resolutions).
 * Specks of real scans are mostly 1-4 pixels.
 */
const SPECK_AREA_AT_200_DPI = 4;
/**
 * Near the text, only blobs of at most this share of its stroke width squared are specks, if that is
 * smaller. A full stop, the dot of an i and the dots of Devanagari and Arabic are about a stroke wide
 * and high, whatever the dpi says: in small print, or in an image that claims 300 dpi but has far
 * fewer pixels, the dpi alone took them for specks.
 */
const SPECK_SHARE_OF_STROKE_SQUARED = 0.35;
/** Near the text: within this share of the height of its letters (the median blob's) of its ink. */
const NEAR_TEXT_SHARE_OF_HEIGHT = 0.5;
/** Stroke widths and letter heights are counted up to this many pixels. */
const MAX_MEASURED = 1024;
/**
 * Black and white when there are at most this many greys in between per black pixel. A 1-bit scan as
 * pdf.js draws it has none; grey scans in the benchmark have 0.56 or more, as every stroke has a soft
 * edge. Counted against the ink, not the page: a sparse grey page has few greys, but no fewer per stroke.
 */
const BITONAL_MAX_GREYS_PER_BLACK = 0.05;
/** Greys darker or lighter than these count as black or white for that test. */
const NEAR_BLACK = 32;
const NEAR_WHITE = 223;
/**
 * A page with more ink runs than one per this many pixels is not print (a halftone photo, pure noise):
 * it is left as it is. Pages of text, even speckled ones, have under one per 20 (0.042 the most, in the
 * benchmark), and the runs' memory (16 bytes each) stays bounded on a 50-megapixel page.
 */
const MIN_PIXELS_PER_RUN = 10;
/**
 * For `marksOfWriting`, ink is darker than this share of the grey of the paper around it. Paper
 * grain and print showing through from the other side of the sheet stay lighter, and so does print
 * too faint for the faint-ink reading of engine/tesseract.ts to find (ADR 57).
 */
const MARK_SHARE_OF_PAPER = 0.9;
/**
 * ...and by at least this many greys, which is the same on white paper and more in a shadow, where a
 * tenth of the paper's grey is no more than its grain.
 */
const MARK_MIN_GREYS_DARKER = 24;
/**
 * The paper's grey is taken tile by tile (each tile's middle grey), this many inches a side, and
 * interpolated between the tiles' middles: small enough to follow the shadow along a book's spine or
 * the uneven light of a photo, which one grey for the whole page turns into a ragged edge of hundreds of
 * blobs; large enough that print never fills half a tile.
 */
const PAPER_TILE_INCHES = 0.25;
/**
 * A mark the size of writing is at least this tall, in inches (0.75 mm: under the x-height of 6 pt
 * print; a ruled line or a scratch is thinner)...
 */
const MARK_MIN_HEIGHT_INCHES = 0.03;
/**
 * ...and at most this tall and this wide (a headline's capitals; a long word written by hand in one
 * stroke). A scanner's dark edge, a fold, a frame, a table's rules and a photo's shapes are larger.
 */
const MARK_MAX_HEIGHT_INCHES = 0.5;
const MARK_MAX_WIDTH_INCHES = 2.5;
/** Rows of work between calls to `pause`, so a browser page stays responsive (as in skew.ts). */
const ROWS_PER_STEP = 256;
/** Runs, or blobs, of work between calls to `pause`. */
const RUNS_PER_STEP = 4096;

export interface Cleaning {
  /** Ink blobs painted over. */
  specks: number;
  /** The page was black and white, so gaps in strokes were closed too. */
  bitonal: boolean;
}

/**
 * Clean `image` (rendered at `dpi`) in place for Tesseract to read. `pause` is awaited every few
 * milliseconds of work (in the browser: give the page a turn).
 */
export async function cleanForReading(
  image: PixelImage,
  dpi: number,
  pause: () => Promise<void> = async () => {},
): Promise<Cleaning> {
  const { width, height } = image;
  const grey = await greyOf(image, pause);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < grey.length; i++) {
    const v = grey[i] ?? 0;
    histogram[v] = (histogram[v] ?? 0) + 1;
  }
  let black = 0;
  let between = 0;
  for (let v = 0; v <= NEAR_BLACK; v++) black += histogram[v] ?? 0;
  for (let v = NEAR_BLACK + 1; v < NEAR_WHITE; v++) between += histogram[v] ?? 0;
  const bitonal = between <= BITONAL_MAX_GREYS_PER_BLACK * black;
  const threshold = bitonal ? 128 : otsu(histogram);

  const runs = await inkRuns(grey, width, height, threshold, pause);
  if (!runs) return { specks: 0, bitonal };
  const maxArea = Math.max(1, Math.round(SPECK_AREA_AT_200_DPI * (dpi / 200) ** 2));
  const area = new Int32Array(runs.count);
  for (let r = 0; r < runs.count; r++) {
    const root = find(runs.parent, r);
    area[root] = (area[root] ?? 0) + (runs.end[r] ?? 0) - (runs.start[r] ?? 0);
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
  }
  const text = await textScale(runs, area, maxArea, pause);
  const nearMax = Math.max(
    1,
    Math.min(maxArea, Math.round(SPECK_SHARE_OF_STROKE_SQUARED * text.stroke ** 2)),
  );
  const nearText =
    nearMax < maxArea && text.height > 0
      ? await blobsNearText(runs, area, maxArea, width, height, text.height, pause)
      : null;
  let specks = 0;
  for (let r = 0; r < runs.count; r++) {
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
    const root = find(runs.parent, r);
    const size = area[root] ?? 0;
    if (size > maxArea || (size > nearMax && nearText?.[root])) continue;
    // A blob's root is its first run (union keeps the lower index).
    if (root === r) specks++;
    paintOver(image, grey, runs.row[r] ?? 0, runs.start[r] ?? 0, runs.end[r] ?? 0, bitonal);
  }
  if (bitonal) await closeGaps(image, grey, pause);
  return { specks, bitonal };
}

/**
 * How many marks on `image` (rendered at `dpi`) are the size of writing: ink blobs as tall and wide as
 * letters or words, clearly darker than the paper around them (ADR 57). A page of print has hundreds, a
 * line of it dozens; a blank page has next to none, whatever its grain, specks, show-through, punch
 * holes, dark edges, shadows or ruled lines. Photos and drawings can have many. 0 for a page that is
 * not print at all (a halftone, noise: MIN_PIXELS_PER_RUN). `pause` as in `cleanForReading`.
 * Marks whose middle `skip` says yes to are left out: those in the words already read (ADR 65).
 */
export async function marksOfWriting(
  image: PixelImage,
  dpi: number,
  pause: () => Promise<void> = async () => {},
  skip: (x: number, y: number) => boolean = () => false,
): Promise<number> {
  const { width, height } = image;
  // Each pixel's grey, then in its place whether it is ink (0) or paper (255).
  const ink = await greyOf(image, pause);
  // The paper's grey at the middle of each tile: most of a tile is paper, so its middle grey is the paper's.
  const tile = Math.max(8, Math.round(PAPER_TILE_INCHES * dpi));
  const columns = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const paper = new Float32Array(columns * rows);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row++) {
    const bottom = Math.min(height, (row + 1) * tile);
    for (let column = 0; column < columns; column++) {
      const right = Math.min(width, (column + 1) * tile);
      histogram.fill(0);
      for (let y = row * tile; y < bottom; y++) {
        for (let i = y * width + column * tile; i < y * width + right; i++) {
          const v = ink[i] ?? 0;
          histogram[v] = (histogram[v] ?? 0) + 1;
        }
      }
      paper[row * columns + column] = median(histogram);
    }
    if (row % 8 === 7) await pause();
  }
  // Between those middles the paper's grey is interpolated, and continued past the outermost ones to
  // the page's edges, so a smooth shadow has no edge at all. Which tile middles a pixel lies between,
  // and how far along, is the same down a column.
  const before = new Int32Array(width);
  const along = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const at = (x + 0.5) / tile - 0.5;
    before[x] = Math.max(0, Math.min(columns - 2, Math.floor(at)));
    along[x] = columns > 1 ? at - (before[x] ?? 0) : 0;
  }
  const limits = new Float32Array(columns + 1);
  for (let y = 0; y < height; y++) {
    const at = (y + 0.5) / tile - 0.5;
    const above = Math.max(0, Math.min(rows - 2, Math.floor(at))) * columns;
    const below = Math.min(above + columns, (rows - 1) * columns);
    const down = rows > 1 ? at - above / columns : 0;
    for (let column = 0; column < columns; column++) {
      const top = paper[above + column] ?? 255;
      const here = top + ((paper[below + column] ?? top) - top) * down;
      limits[column] = Math.min(MARK_SHARE_OF_PAPER * here, here - MARK_MIN_GREYS_DARKER);
    }
    for (let x = 0, i = y * width; x < width; x++, i++) {
      const left = limits[before[x] ?? 0] ?? 0;
      const limit = left + ((limits[(before[x] ?? 0) + 1] ?? left) - left) * (along[x] ?? 0);
      ink[i] = (ink[i] ?? 255) < limit ? 0 : 255;
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  const runs = await inkRuns(ink, width, height, 128, pause);
  if (!runs) return 0;
  // A blob's root is its first run, so its top row; runs come in row order, so the last run seen is
  // its bottom row (as in textScale).
  const bottom = new Int32Array(runs.count);
  const left = new Int32Array(runs.count).fill(width);
  const right = new Int32Array(runs.count);
  for (let r = 0; r < runs.count; r++) {
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
    const root = find(runs.parent, r);
    bottom[root] = runs.row[r] ?? 0;
    left[root] = Math.min(left[root] ?? width, runs.start[r] ?? 0);
    right[root] = Math.max(right[root] ?? 0, runs.end[r] ?? 0);
  }
  const minHeight = Math.max(2, Math.round(MARK_MIN_HEIGHT_INCHES * dpi));
  let marks = 0;
  for (let r = 0; r < runs.count; r++) {
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
    if (runs.parent[r] !== r) continue;
    const tall = (bottom[r] ?? 0) - (runs.row[r] ?? 0) + 1;
    const wide = (right[r] ?? 0) - (left[r] ?? 0);
    if (tall < minHeight || tall > MARK_MAX_HEIGHT_INCHES * dpi || wide > MARK_MAX_WIDTH_INCHES * dpi)
      continue;
    if (!skip((left[r] ?? 0) + wide / 2, (runs.row[r] ?? 0) + tall / 2)) marks++;
  }
  return marks;
}

/** Each pixel's brightness, 0-255 (green counted twice: close to luma, and cheap). */
async function greyOf(image: PixelImage, pause: () => Promise<void>): Promise<Uint8Array> {
  const { width, height, channels, data } = image;
  const grey = new Uint8Array(width * height);
  for (let y = 0, i = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++, p += channels) {
      grey[i] =
        channels < 3 ? (data[p] ?? 0) : ((data[p] ?? 0) + 2 * (data[p + 1] ?? 0) + (data[p + 2] ?? 0)) >> 2;
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  return grey;
}

/** The grey that best splits the page into ink and paper (Otsu's method, as Tesseract's own). */
export function otsu(histogram: Uint32Array): number {
  let total = 0;
  let sum = 0;
  for (let v = 0; v < 256; v++) {
    total += histogram[v] ?? 0;
    sum += v * (histogram[v] ?? 0);
  }
  let below = 0;
  let belowSum = 0;
  let best = 0;
  let bestSpread = -1;
  for (let v = 0; v < 256; v++) {
    below += histogram[v] ?? 0;
    belowSum += v * (histogram[v] ?? 0);
    const above = total - below;
    if (!below || !above) continue;
    const difference = belowSum / below - (sum - belowSum) / above;
    const spread = below * above * difference * difference;
    if (spread > bestSpread) {
      bestSpread = spread;
      best = v;
    }
  }
  // Ink is darker than the split: `grey < threshold`.
  return best + 1;
}

interface Runs {
  count: number;
  row: Int32Array;
  start: Int32Array;
  /** Exclusive. */
  end: Int32Array;
  /** Union-find over runs: runs that touch (also corner to corner) are one blob. */
  parent: Int32Array;
}

/**
 * The page's ink as horizontal runs, joined into blobs. Runs, not a label per pixel: a page of text
 * has far fewer runs than pixels (a capped page has up to ~50 million). Null when there are too many
 * for the page to be print (MIN_PIXELS_PER_RUN).
 */
async function inkRuns(
  grey: Uint8Array,
  width: number,
  height: number,
  threshold: number,
  pause: () => Promise<void>,
): Promise<Runs | null> {
  const most = Math.floor((width * height) / MIN_PIXELS_PER_RUN);
  let capacity = 1024;
  let runs: Runs = {
    count: 0,
    row: new Int32Array(capacity),
    start: new Int32Array(capacity),
    end: new Int32Array(capacity),
    parent: new Int32Array(capacity),
  };
  const grow = () => {
    capacity *= 2;
    const bigger = (a: Int32Array) => {
      const b = new Int32Array(capacity);
      b.set(a);
      return b;
    };
    runs = {
      count: runs.count,
      row: bigger(runs.row),
      start: bigger(runs.start),
      end: bigger(runs.end),
      parent: bigger(runs.parent),
    };
  };
  let previousFirst = 0;
  let previousEnd = 0;
  for (let y = 0; y < height; y++) {
    const first = runs.count;
    const offset = y * width;
    let above = previousFirst;
    for (let x = 0; x < width;) {
      if ((grey[offset + x] ?? 255) >= threshold) {
        x++;
        continue;
      }
      const start = x;
      while (x < width && (grey[offset + x] ?? 255) < threshold) x++;
      if (runs.count === most) return null;
      if (runs.count === capacity) grow();
      const r = runs.count++;
      runs.row[r] = y;
      runs.start[r] = start;
      runs.end[r] = x;
      runs.parent[r] = r;
      // Join every run in the row above that touches this one, corners included.
      while (above < previousEnd && (runs.end[above] ?? 0) < start) above++;
      for (let a = above; a < previousEnd && (runs.start[a] ?? 0) <= x; a++) union(runs.parent, a, r);
    }
    previousFirst = first;
    previousEnd = runs.count;
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  return runs;
}

/** The middle value of a histogram of counts (0 if it is empty). */
function median(histogram: Uint32Array): number {
  let total = 0;
  for (const count of histogram) total += count;
  for (let v = 0, seen = 0; v < histogram.length; v++) {
    seen += histogram[v] ?? 0;
    if (seen * 2 >= total && total > 0) return v;
  }
  return 0;
}

/**
 * The text's own size, from the blobs larger than specks: its stroke width (the median run: most runs
 * cross a stroke) and its letters' height (the median blob's). 0 for both when there are none.
 */
async function textScale(
  runs: Runs,
  area: Int32Array,
  maxArea: number,
  pause: () => Promise<void>,
): Promise<{ stroke: number; height: number }> {
  const strokes = new Uint32Array(MAX_MEASURED + 1);
  const heights = new Uint32Array(MAX_MEASURED + 1);
  // A blob's root is its first run, so its top row; runs come in row order, so its last run seen is its
  // bottom row.
  const bottom = new Int32Array(runs.count);
  for (let r = 0; r < runs.count; r++) {
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
    const root = find(runs.parent, r);
    if ((area[root] ?? 0) <= maxArea) continue;
    const length = Math.min(MAX_MEASURED, (runs.end[r] ?? 0) - (runs.start[r] ?? 0));
    strokes[length] = (strokes[length] ?? 0) + 1;
    bottom[root] = runs.row[r] ?? 0;
  }
  for (let r = 0; r < runs.count; r++) {
    if (runs.parent[r] !== r || (area[r] ?? 0) <= maxArea) continue;
    const tall = Math.min(MAX_MEASURED, (bottom[r] ?? 0) - (runs.row[r] ?? 0) + 1);
    heights[tall] = (heights[tall] ?? 0) + 1;
  }
  return { stroke: median(strokes), height: median(heights) };
}

/**
 * Which blobs no larger than specks are near the text: within NEAR_TEXT_SHARE_OF_HEIGHT of `letter`
 * (its letters' height) of a larger blob. Measured in cells of half that distance, which is close
 * enough and fast. Indexed by a blob's root.
 */
async function blobsNearText(
  runs: Runs,
  area: Int32Array,
  maxArea: number,
  width: number,
  height: number,
  letter: number,
  pause: () => Promise<void>,
): Promise<Uint8Array> {
  const near = Math.max(1, Math.round(NEAR_TEXT_SHARE_OF_HEIGHT * letter));
  const cell = Math.max(1, Math.floor(near / 2));
  const reach = Math.ceil(near / cell);
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  // Cells with text in them, then grown by `reach` cells across and down.
  const text = new Uint8Array(columns * rows);
  for (let r = 0; r < runs.count; r++) {
    if ((area[find(runs.parent, r)] ?? 0) <= maxArea) continue;
    const row = Math.floor((runs.row[r] ?? 0) / cell) * columns;
    text.fill(
      1,
      row + Math.floor((runs.start[r] ?? 0) / cell),
      row + Math.floor(((runs.end[r] ?? 1) - 1) / cell) + 1,
    );
  }
  const across = new Uint8Array(columns * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0, i = y * columns; x < columns; x++, i++) {
      if (text[i])
        across.fill(1, y * columns + Math.max(0, x - reach), y * columns + Math.min(columns, x + reach + 1));
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  const grown = text.fill(0);
  for (let y = 0; y < rows; y++) {
    for (let x = 0, i = y * columns; x < columns; x++, i++) {
      if (!across[i]) continue;
      for (let d = Math.max(0, y - reach); d <= Math.min(rows - 1, y + reach); d++)
        grown[d * columns + x] = 1;
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  const nearText = new Uint8Array(runs.count);
  for (let r = 0; r < runs.count; r++) {
    if (r % RUNS_PER_STEP === RUNS_PER_STEP - 1) await pause();
    const root = find(runs.parent, r);
    if ((area[root] ?? 0) > maxArea || nearText[root]) continue;
    const row = Math.floor((runs.row[r] ?? 0) / cell) * columns;
    const last = row + Math.floor(((runs.end[r] ?? 1) - 1) / cell);
    for (let i = row + Math.floor((runs.start[r] ?? 0) / cell); i <= last; i++) {
      if (grown[i]) {
        nearText[root] = 1;
        break;
      }
    }
  }
  return nearText;
}

function find(parent: Int32Array, r: number): number {
  let root = r;
  while (parent[root] !== root) root = parent[root] ?? root;
  for (let next = r; next !== root;) {
    const up = parent[next] ?? root;
    parent[next] = root;
    next = up;
  }
  return root;
}

function union(parent: Int32Array, a: number, b: number) {
  const ra = find(parent, a);
  const rb = find(parent, b);
  if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
}

/**
 * Paint one run of a speck with the paper next to it: white on a black-and-white page, else the
 * lighter of the two pixels either end of the run (a run ends where the ink does; the lighter one is
 * past any soft edge the speck has).
 */
function paintOver(
  image: PixelImage,
  grey: Uint8Array,
  y: number,
  start: number,
  end: number,
  bitonal: boolean,
) {
  const { width, channels, data } = image;
  const row = y * width;
  const left = start > 0 ? start - 1 : end;
  const right = end < width ? end : start - 1;
  const paper = Math.max(0, (grey[row + left] ?? 0) >= (grey[row + right] ?? 0) ? left : right);
  for (let c = 0; c < Math.min(channels, 3); c++) {
    const value = bitonal ? 255 : (data[(row + paper) * channels + c] ?? 255);
    for (let x = start; x < end; x++) data[(row + x) * channels + c] = value;
  }
  for (let x = start; x < end; x++) grey[row + x] = 255;
}

/**
 * Close gaps of a pixel in black-and-white ink (a 2 x 2 closing: grow the ink a pixel, then shrink
 * it back), so strokes a 1-bit scan broke apart are whole again. Ink only grows into gaps it encloses,
 * so only pixels next to ink are looked at again.
 */
async function closeGaps(image: PixelImage, grey: Uint8Array, pause: () => Promise<void>) {
  const { width: w, height: h, channels, data } = image;
  // Each ink pixel grows into the pixels right of it, below it and diagonally below right.
  const grown = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if ((grey[i] ?? 255) >= 128) continue;
      grown[i] = 1;
      if (x + 1 < w) grown[i + 1] = 1;
      if (y + 1 < h) {
        grown[i + w] = 1;
        if (x + 1 < w) grown[i + w + 1] = 1;
      }
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
  // Shrinking back keeps a pixel when it and its right, lower and lower-right neighbours all grew
  // (past the edges counts as grown, so ink there isn't eaten away). Ink pixels always stay.
  for (let y = 0, i = 0; y < h; y++) {
    const lastRow = y + 1 >= h;
    for (let x = 0; x < w; x++, i++) {
      if (!grown[i] || (grey[i] ?? 255) < 128) continue;
      const lastColumn = x + 1 >= w;
      if (
        (lastColumn || grown[i + 1]) &&
        (lastRow || grown[i + w]) &&
        (lastColumn || lastRow || grown[i + w + 1])
      ) {
        for (let c = 0, p = i * channels; c < Math.min(channels, 3); c++) data[p + c] = 0;
      }
    }
    if (y % ROWS_PER_STEP === ROWS_PER_STEP - 1) await pause();
  }
}
