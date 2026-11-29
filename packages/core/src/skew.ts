// How far a page's text lines are tilted, measured from the pixels alone (ADR 16).
//
// Tesseract finds the tilt as part of its layout analysis, from the left and right edges of text
// that line up down the page. It only searches about 4 degrees either side of vertical for those
// edges, so on pages tilted more steeply it often finds none, takes the page as straight, and then
// discards the tilted lines it cannot follow: the page reads as empty. This measures the tilt the
// way Leptonica's pixFindSkew does (as ocrmypdf --deskew uses it), from the text lines themselves:
// shear the ink by each candidate angle and keep the angle at which the rows of ink are sharpest.

/** An 8-bit image: 1 (gray), 3 (RGB) or 4 (RGBA) bytes per pixel, rows top to bottom. */
export interface PixelImage {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
}

export interface SkewEstimate {
  /** Tilt of the text lines in degrees, counter-clockwise (the convention of `Recognition.skew`). */
  degrees: number;
  /** How much sharper the rows are at that angle than at a typical angle; near 1: no clear lines. */
  confidence: number;
}

/** Angles searched either way. Steeper than this, a page is closer to sideways (ADR 7). */
const MAX_SKEW_DEGREES = 30;
/** The fine search runs at 75 dpi: 11 pt lines stay several pixels tall and apart. */
const FINE_DPI = 75;
/** The sweep over every angle runs at half that, in half-degree steps, which still lands on the peak. */
const COARSE_STEP = 0.5;
const FINE_STEP = 0.05;
/**
 * How much work runs between calls to `pause`, so a browser page stays responsive: a few ms each
 * (a 300 dpi page is ~3300 rows, and ~120 angles in the sweep).
 */
const ROWS_PER_STEP = 256;
const ANGLES_PER_STEP = 15;
/** Fewer dark cells than this is not a page of text (blank, a stray mark): no estimate. */
const MIN_DARK_CELLS = 200;

/**
 * The tilt of the text lines on `image` (rendered at `dpi`), or null when the page has too little
 * ink to tell. The caller decides from `confidence` whether to trust it. `pause` is awaited every few
 * milliseconds of work (in the browser: give the page a turn).
 */
export async function estimateSkew(
  image: PixelImage,
  dpi: number,
  pause: () => Promise<void> = async () => {},
): Promise<SkewEstimate | null> {
  const fine = await darkCells(image, Math.max(1, Math.round(dpi / FINE_DPI)), pause);
  if (fine.count < MIN_DARK_CELLS) return null;
  const coarse = halve(fine);

  let best = 0;
  let bestScore = -1;
  const scores: number[] = [];
  for (let i = -MAX_SKEW_DEGREES / COARSE_STEP; i <= MAX_SKEW_DEGREES / COARSE_STEP; i++) {
    const score = rowSharpness(coarse, i * COARSE_STEP);
    scores.push(score);
    if (i % ANGLES_PER_STEP === 0) await pause();
    if (score > bestScore) [best, bestScore] = [i * COARSE_STEP, score];
  }
  scores.sort((a, b) => a - b);
  const typical = scores[scores.length >> 1] ?? 0;
  const confidence = typical > 0 ? bestScore / typical : 0;

  const center = best;
  bestScore = -1;
  const span = Math.round(COARSE_STEP / FINE_STEP);
  for (let i = -span; i <= span; i++) {
    await pause(); // each angle shears every ink cell at 75 dpi
    const degrees = center + i * FINE_STEP;
    const score = rowSharpness(fine, degrees);
    if (score > bestScore) [best, bestScore] = [degrees, score];
  }
  return { degrees: Math.round(best * 100) / 100, confidence };
}

/** Ink positions on a reduced grid; `weights[i]` is how many dark cells of the finer grid it holds. */
interface DarkCells {
  xs: Int32Array;
  ys: Int32Array;
  weights: Float64Array;
  count: number;
  width: number;
  height: number;
}

/**
 * Reduce the image by `factor` in each direction and keep the cells that are mostly ink. The
 * threshold is Otsu's, from the reduced image, so gray paper or faint print still separate.
 */
async function darkCells(image: PixelImage, factor: number, pause: () => Promise<void>): Promise<DarkCells> {
  const { width, height, channels, data } = image;
  const w = Math.floor(width / factor);
  const h = Math.floor(height / factor);
  const sums = new Float64Array(w * h);
  const rowLength = width * channels;
  for (let y = 0; y < h * factor; y++) {
    if (y % ROWS_PER_STEP === 0) await pause();
    const cells = Math.floor(y / factor) * w;
    for (let cx = 0, p = y * rowLength; cx < w; cx++) {
      let sum = 0;
      for (let k = 0; k < factor; k++, p += channels) {
        // Green weighs most in luminance. Gray images have one channel.
        sum += channels >= 3 ? data[p]! + 2 * data[p + 1]! + data[p + 2]! : 4 * data[p]!;
      }
      sums[cells + cx]! += sum;
    }
  }
  const histogram = new Float64Array(256);
  const means = new Uint8Array(w * h);
  const area = 4 * factor * factor;
  for (let i = 0; i < means.length; i++) {
    const mean = Math.min(255, Math.round(sums[i]! / area));
    means[i] = mean;
    histogram[mean]!++;
  }
  const threshold = otsu(histogram, means.length);
  let count = 0;
  for (let i = 0; i < means.length; i++) if (means[i]! <= threshold) count++;
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  for (let i = 0, k = 0; i < means.length; i++) {
    if (means[i]! > threshold) continue;
    xs[k] = i % w;
    ys[k++] = Math.floor(i / w);
  }
  return { xs, ys, weights: new Float64Array(count).fill(1), count, width: w, height: h };
}

/** The same ink on a grid half as fine: fewer points to shear for the sweep over every angle. */
function halve(cells: DarkCells): DarkCells {
  const w = Math.ceil(cells.width / 2);
  const h = Math.ceil(cells.height / 2);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < cells.count; i++)
    grid[(cells.ys[i]! >> 1) * w + (cells.xs[i]! >> 1)]! += cells.weights[i]!;
  let count = 0;
  for (const weight of grid) if (weight > 0) count++;
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  const weights = new Float64Array(count);
  for (let i = 0, k = 0; i < grid.length; i++) {
    if (grid[i] === 0) continue;
    xs[k] = i % w;
    ys[k] = Math.floor(i / w);
    weights[k++] = grid[i]!;
  }
  return { xs, ys, weights, count, width: w, height: h };
}

/** Otsu's threshold: the gray level that best splits the histogram into ink and paper. */
function otsu(histogram: Float64Array, total: number): number {
  let sumAll = 0;
  for (let v = 0; v < 256; v++) sumAll += v * histogram[v]!;
  let below = 0;
  let sumBelow = 0;
  let best = 0;
  let threshold = 127;
  for (let v = 0; v < 255; v++) {
    below += histogram[v]!;
    if (below === 0) continue;
    const above = total - below;
    if (above === 0) break;
    sumBelow += v * histogram[v]!;
    const between = below * above * (sumBelow / below - (sumAll - sumBelow) / above) ** 2;
    if (between > best) [best, threshold] = [between, v];
  }
  return threshold;
}

/**
 * Leptonica's differential square sum: shear the ink so that lines tilted by `degrees` become
 * horizontal, total it per row, and sum the squared change from row to row. Lines of text with
 * clear gaps between them give big changes; at a wrong angle each row mixes several lines and the
 * changes are small.
 */
function rowSharpness(cells: DarkCells, degrees: number): number {
  // A line tilted counter-clockwise rises to the right: y = y0 - x * tan(a), so y + x * tan(a) is
  // the same all along it.
  const slope = Math.tan((degrees * Math.PI) / 180);
  const offset = Math.ceil(Math.abs(slope) * cells.width) + 1;
  const rows = new Float64Array(cells.height + 2 * offset + 2);
  const { xs, ys, weights, count } = cells;
  for (let i = 0; i < count; i++) rows[Math.round(ys[i]! + xs[i]! * slope) + offset]! += weights[i]!;
  let sum = 0;
  for (let r = 1; r < rows.length; r++) {
    const d = rows[r]! - rows[r - 1]!;
    sum += d * d;
  }
  return sum;
}
