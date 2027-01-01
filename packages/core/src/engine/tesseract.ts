import Tesseract from 'tesseract.js';
import type { LoadedModel } from '../langs/models';
import { halveImage, renderedPixels, type Rotation, turnImage, yieldToMain } from '../render';
import { usesArabicMarks, withArabicMarks } from './arabic';
import { readableRightToLeft } from './layer';
import { marksOfWriting } from '../clean';
import { type DoubtfulWord, doubtfulWords, type ReadWord } from '../doubtful';
import { estimateSkew } from '../skew';

export interface TesseractAssets {
  /** tesseract.js worker script (`worker.min.js`). */
  workerUrl: string;
  /** Folder holding the tesseract.js-core `*-lstm.wasm.js` builds (the best one for the CPU is picked), or one build's URL. */
  coreUrl: string;
}

export interface Recognition {
  text: string;
  /** One-page, text-only PDF from Tesseract's own renderer (invisible GlyphLessFont text). */
  layerPdf: Uint8Array;
  /** Mean word confidence, 0-100. */
  confidence: number;
  /**
   * How far the page's text is tilted, in degrees counter-clockwise. Tesseract read a straightened
   * copy of the image and built `layerPdf` against it, so the layer must be turned back by this much
   * (around its centre) to line up with the page. 0 when the tilt is under ~0.3 degrees: read as is.
   * Usually Tesseract's own measurement; for steep tilts it misses, ours (ADR 16).
   */
  skew: number;
  /**
   * Degrees clockwise the page image was turned before reading, because its text ran sideways or
   * upside down (ADR 7). `layerPdf` is built against the turned image, as if the page had that much
   * more /Rotate. Applied before `skew`.
   */
  rotation: Rotation;
  /**
   * No text was read, though the page has marks the size of writing, in rows as lines of text are
   * (ADR 57): print too faint or too poor to read, sometimes a picture or the other side of the sheet
   * showing through. Worth a look; a page that is simply blank is not.
   */
  unreadInk: boolean;
  /** The words Tesseract was unsure of, in reading order, where they are on the page (ADR 68). */
  doubtful: DoubtfulWord[];
}

export type TesseractWorker = Tesseract.Worker;

/** A recognition while it is still being chosen, with what that needs to know. */
interface Reading extends Omit<Recognition, 'doubtful'> {
  /** Each word and where it is, in the straightened copy Tesseract read; null when it did not say. */
  words: ReadWord[] | null;
  /** How many lines layout analysis found there that came out without a word: a sign of dropped ones. */
  emptyLines: number;
}

// Tiny WebAssembly modules that only validate where the instruction set exists. Same probes, and
// the same choice below, as tesseract.js makes inside its worker (via wasm-feature-detect,
// Apache-2.0), made here instead so the file can be downloaded - and preloaded - ahead of time.
const SIMD_PROBE = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98,
  11,
];
const RELAXED_SIMD_PROBE = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2,
  253, 15, 253, 128, 2, 11,
];
const supports = (probe: number[]) => {
  try {
    return WebAssembly.validate(new Uint8Array(probe));
  } catch {
    return false;
  }
};

/**
 * The exact tesseract.js-core build this browser will run: relaxed-SIMD, SIMD or plain, LSTM-only.
 * `coreUrl` may already name a file (e.g. the benchmark pins one); it is then used as is.
 */
export function coreScriptUrl(coreUrl: string): string {
  if (coreUrl.endsWith('.js')) return coreUrl;
  const folder = coreUrl.endsWith('/') ? coreUrl : `${coreUrl}/`;
  const variant = supports(RELAXED_SIMD_PROBE)
    ? 'relaxedsimd-lstm'
    : supports(SIMD_PROBE)
      ? 'simd-lstm'
      : 'lstm';
  return `${folder}tesseract-core-${variant}.wasm.js`;
}

export const defaultWorkerCount = (): number =>
  Math.max(1, Math.min((globalThis.navigator?.hardwareConcurrency ?? 4) - 1, 8));

/**
 * Start `count` workers with the given, already verified models (see langs/models.ts). Models are
 * handed over as bytes, so Tesseract.js never downloads or caches anything itself.
 */
export function startWorkers(
  count: number,
  assets: TesseractAssets,
  models: readonly LoadedModel[],
): Promise<TesseractWorker[]> {
  return Promise.all(
    Array.from({ length: count }, async () => {
      const worker = await Tesseract.createWorker([...models], Tesseract.OEM.LSTM_ONLY, {
        workerPath: assets.workerUrl,
        // A file, not the folder: the same one prepareEngine() downloaded (and maybe preloaded).
        corePath: coreScriptUrl(assets.coreUrl),
        cacheMethod: 'none',
      });
      // Tesseract's library API defaults to PSM 6 (one uniform block of text); the `tesseract`
      // command line - and therefore ocrmypdf - uses PSM 3 (automatic layout analysis). Without
      // this, multi-column pages are read straight across columns.
      // Rows of mostly small specks are kept, not dropped as noise: Arabic letters' dots made whole
      // lines vanish, a different one with each slight change in the pixels (ADR 40).
      // Ink is told from paper by the paper around it (Sauvola), not by one grey for the whole page:
      // on a photo of a page, or old paper, the paper in a shadow is darker than that grey, and the
      // text there was lost with it (ADR 52). How much darker than that paper ink must be is
      // Tesseract's own setting, named here because a faint page is read again with another (ADR 57).
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.AUTO,
        textord_noise_rejrows: '0',
        thresholding_method: PAPER_AROUND,
        thresholding_kfactor: INK_KFACTOR,
        // In small thin print a 1 reads as a "|", which documents hardly ever print (ADR 65).
        tessedit_char_blacklist: '|',
      });
      if (usesArabicMarks(models.map(({ code }) => code))) arabicMarks.add(worker);
      return worker;
    }),
  );
}

/** Workers whose languages are written with Arabic punctuation, which Tesseract often misreads (ADR 81). */
const arabicMarks = new WeakSet<TesseractWorker>();

/**
 * Workers that were terminated. tesseract.js 7 sends a job to a terminated worker through a null
 * reference in an async function nobody awaits: the job never settles and the page gets an unhandled
 * rejection ("null is not an object (evaluating 'e.postMessage')" in WebKit). So nothing may call a
 * worker once it is stopped, even when the stop came while this page was waiting on an earlier job.
 */
const stopped = new WeakSet<TesseractWorker>();

/** Terminate a worker. A job it was running never settles: race waits on it against the abort signal. */
export function stopWorker(worker: TesseractWorker): Promise<unknown> {
  stopped.add(worker);
  return worker.terminate();
}

const throwIfStopped = (worker: TesseractWorker) => {
  if (stopped.has(worker)) throw new Error('The OCR worker was stopped');
};

/**
 * Workers that failed at something extra on a page that was read all the same (ADR 65). After a failure
 * inside Tesseract a worker may fail every later page too, so the pipeline replaces these (ADR 28).
 */
const failed = new WeakSet<TesseractWorker>();
export const hasFailed = (worker: TesseractWorker): boolean => failed.has(worker);

/**
 * A page that reads as next to nothing gets a second look (ADR 16, 57): fewer words than this, and
 * the tilt measured from its pixels is tried, then a reading that takes fainter ink for ink.
 */
const FEW_WORDS = 3;
/** Rows sharper than this many times the typical angle's: text lines, not noise or a photo. */
const MIN_SKEW_CONFIDENCE = 5;
/** A measured tilt this close to the one Tesseract used would read the same. */
const MIN_SKEW_DIFFERENCE = 1;
/**
 * The second reading is kept only if Tesseract trusts it at least this much (mean word confidence,
 * the threshold ADR 7 uses; real pages read at 60-93 there). Straightened text reads at 90 or more;
 * junk read from a photo, texture or drawing would only add invisible words to search and copy.
 */
const MIN_RETRY_CONFIDENCE = 50;
/** Tesseract's ways to tell ink from paper: by the paper around it (Sauvola), or one grey for the page (Otsu). */
const PAPER_AROUND = '2';
const ONE_GREY = '0';
/**
 * How much darker than the paper around it a pixel must be to count as ink: Sauvola's k (ADR 52), at
 * Tesseract's own value. Print lighter than about 0.7 of the paper's grey (grey 188 on white) is all
 * taken for paper with it, and the page reads as empty.
 */
const INK_KFACTOR = '0.34';
/**
 * The k for the second reading of a page that read as next to nothing (ADR 57): ink from about 0.9 of
 * the paper's grey (grey 220 on white, 210 on grey paper with grain). Not for every page: paper grain
 * and show-through come that close to the paper too.
 */
const FAINT_INK_KFACTOR = '0.1';
/**
 * A page with at least this many marks the size of writing (`marksOfWriting`) has something on it to
 * read: about four words. Fewer are what blank pages have: punch holes, staple marks, stains, the
 * ragged edge of a shadow.
 */
const MIN_MARKS_OF_WRITING = 20;
/**
 * A reading for faint ink is kept only if it accounts for the marks on the page: at least this many
 * characters a mark. Print has about one a mark in Latin script, more where letters join (Devanagari
 * 3.2, Arabic 1.2-1.7) and fewer where a character is several strokes (Chinese 0.52-0.65). The few
 * stray "words" Tesseract reads from a photo, or from print showing through the paper, came to at
 * most 0.31 (ADR 57), and it trusts them as much as real ones: they are short.
 */
const MIN_CHARACTERS_PER_MARK = 0.4;
/**
 * A page with such marks and no words is said to have unread ink only if its ink also falls into rows
 * at least this sharp (the confidence of the tilt measurement, as MIN_SKEW_CONFIDENCE): print measured
 * 28 or more (ADR 16, 57), 20 photos 24 at most. Close, so some pictures are still flagged.
 */
const MIN_LINES_CONFIDENCE = 25;
/**
 * A page read with a mean confidence below this may be sideways or upside down (ADR 7): measured,
 * upright pages read at 93-95 and turned ones at 33-41, and none of 40 real upright scans (60-93) fell
 * below it.
 */
const TURN_BELOW_CONFIDENCE = 50;
/**
 * With fewer words than this, a low confidence says less (a photo, a stamp, a drawing read as a few
 * junk words), so the turned reading must be one Tesseract trusts, not only trusts more (ADR 57).
 */
const TURN_SURE_WORDS = 20;
/** The orientation is chosen from quicker readings at about this resolution. */
const TURN_TEST_DPI = 150;
/**
 * A page with a line that came out empty is read again when at least this many marks the size of writing,
 * and at least this share of all of them, lie outside every word that was read (ADR 65): layout analysis
 * dropped lines, as it does where print is smeared. Measured: 5-23% on such pages, 3% at most on
 * others but a few letters with handwriting on them.
 */
const MIN_MARKS_MISSED = 25;
const MIN_SHARE_MISSED = 0.05;
/**
 * With this many empty lines it is read again whatever was missed (ADR 69): the layout is broken up, and
 * columns may have been read straight across with every word in place. Small print in two columns had 16-35;
 * other pages that read well had 7 at most, those of a register in 7 pt up to 11.
 */
const MANY_EMPTY_LINES = 10;
/**
 * Ink this close to a word that was read, as a share of the word's height, belongs to it: Tesseract's boxes
 * leave out parts of Chinese characters and the dots of Nastaliq. Under half a line, so a dropped line's
 * ink isn't taken for its neighbour's.
 */
const WORD_MARGIN = 0.4;
/** Another reading is kept only if it has at most this share of the first one's empty lines (ADR 69)... */
const MAX_EMPTY_LINES_LEFT = 0.5;
/**
 * ...and at least this share as many words: one grey for the whole page loses text in a shadow. It read
 * 0.83 or more as many on pages it was right for.
 */
const MIN_WORDS_KEPT = 0.75;
/**
 * ...and is trusted nearly as much. One block also reads what layout analysis had set aside as a picture: a
 * hundred junk words from a photo cost 13-16 points of confidence, a handwritten note 18. Lines found on
 * smeared pages cost 4 at most. The words themselves don't tell: right ones there score low too.
 */
const MAX_CONFIDENCE_LOST = 5;
/**
 * ...and does not lose writing the reading before it had: at most this many more marks lie outside its words,
 * and on a page with little on it at most MIN_SHARE_MISSED of them all.
 * Empty lines, words and confidence can all look better for it, where text in a shadow is simply gone.
 */
const MAX_MARKS_LOST = 25;
/**
 * One block is right for a page of one column only: then it has at least this share of the words layout
 * analysis found, in the same order. Measured: 0.95-1.00 with one column, 0.45-0.54 with two, which one
 * block runs together line by line. Near the first, so that a page partly in columns keeps its order too.
 */
const MIN_WORDS_IN_ORDER = 0.9;

/**
 * Read a page image (the PPM from `renderPage`). A page whose reading looks like a turned page's is
 * also read at 150 dpi in each quarter turn, and read again at full resolution in the turn Tesseract
 * trusts most; that reading is kept if Tesseract trusts it more than the first (ADR 7). A page of a
 * few words is tried the same way (a title page, a divider, a caption: ADR 57), and its turned
 * reading kept only if Tesseract trusts it outright. Last, a page whose lines were
 * dropped or broken up is read again with other settings (ADR 65, 69).
 */
export async function recognize(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
): Promise<Recognition> {
  const upright = await readUpright(worker, image, dpi);
  const {
    words,
    emptyLines: _emptyLines,
    ...recognition
  } = await readMissedLines(worker, upright.image, dpi, upright.reading);
  const size = words && renderedPixels(upright.image);
  const { skew, rotation } = recognition;
  return { ...recognition, doubtful: size ? doubtfulWords(words, size, skew, rotation) : [] };
}

/** The page's best reading in any quarter turn, and the image, so turned, that it was read from. */
async function readUpright(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
): Promise<{ reading: Reading; image: ArrayBuffer }> {
  const first = await readStraightened(worker, image, dpi);
  const asIs = { reading: first, image };
  const words = wordCount(first.text);
  if (first.confidence >= TURN_BELOW_CONFIDENCE || words === 0) return asIs;
  const rotation = await likelyRotation(worker, image, dpi);
  if (rotation === 0) return asIs;
  const turnedImage = await turnImage(image, rotation);
  const turned = await readStraightened(worker, turnedImage, dpi);
  // Tesseract gives a reading without words a confidence too (95): that is not a better reading.
  if (!wordCount(turned.text)) return asIs;
  const trusted = words >= TURN_SURE_WORDS || turned.confidence >= MIN_RETRY_CONFIDENCE;
  return trusted && turned.confidence > first.confidence
    ? { reading: { ...turned, rotation }, image: turnedImage }
    : asIs;
}

/**
 * `first`, or a better reading if layout analysis went wrong in it: where print is small, smeared or
 * doubled it drops whole lines, or breaks columns up (ADR 65, 69). Telling ink from paper by one grey for
 * the whole page (Otsu) mostly mends that; it is not the first choice, as it loses text in shadows (ADR
 * 52). A page of one column is then read best as a single block, with no layout to analyse; that runs
 * columns together (ADR 10), so the order of the words decides between the two.
 */
async function readMissedLines(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
  first: Reading,
): Promise<Reading> {
  const pixels = renderedPixels(image);
  const words = wordCount(first.text);
  // Most pages have no such line, and pay nothing more.
  if (!pixels || !first.emptyLines || words < FEW_WORDS) return first;
  const missedBy = (reading: Reading) => countMissed(reading, pixels, dpi);
  const sound = (reading: Reading) =>
    reading.words !== null &&
    reading.confidence >= MIN_RETRY_CONFIDENCE &&
    reading.confidence >= first.confidence - MAX_CONFIDENCE_LOST &&
    reading.emptyLines <= MAX_EMPTY_LINES_LEFT * first.emptyLines &&
    wordCount(reading.text) >= MIN_WORDS_KEPT * words;
  let best = first;
  try {
    const { missed, all } = await missedBy(first);
    const missedMuch = missed >= Math.max(MIN_MARKS_MISSED, MIN_SHARE_MISSED * all);
    if (first.emptyLines < MANY_EMPTY_LINES && !missedMuch) return first;
    const columns = await readWithOneGrey(worker, image, dpi, first.skew, Tesseract.PSM.AUTO);
    if (!sound(columns)) return first;
    const missedNext = (await missedBy(columns)).missed;
    const mayLose = Math.min(MAX_MARKS_LOST, MIN_SHARE_MISSED * all);
    if (missedNext > missed + mayLose) return first;
    best = { ...columns, rotation: first.rotation };
    const block = await readWithOneGrey(worker, image, dpi, first.skew, Tesseract.PSM.SINGLE_BLOCK);
    if (
      sound(block) &&
      wordsInOrder(columns.text, block.text) >= MIN_WORDS_IN_ORDER &&
      (await missedBy(block)).missed <= missedNext + mayLose
    )
      best = { ...block, rotation: first.rotation };
  } catch (error) {
    // Looking again only helps: a page it fails on keeps the best reading so far, unless the worker is gone.
    if (stopped.has(worker)) throw error;
    failed.add(worker);
  }
  return best;
}

/** The marks the size of writing on the page, and those of them outside every word that was read (ADR 65). */
async function countMissed(
  reading: Reading,
  pixels: NonNullable<ReturnType<typeof renderedPixels>>,
  dpi: number,
): Promise<{ all: number; missed: number }> {
  const read = inWords(reading, pixels);
  let all = 0;
  const missed = await marksOfWriting(pixels, dpi, yieldToMain, (x, y) => {
    all++;
    return read(x, y);
  });
  return { all, missed };
}

/** Whether a point of the page image is in one of the reading's words, or beside it (WORD_MARGIN). */
function inWords({ words, skew }: Reading, { width, height }: { width: number; height: number }) {
  // The words are where they are in the copy turned straight, around the image's centre.
  const angle = (skew * Math.PI) / 180;
  const [cx, cy, cos, sin] = [width / 2, height / 2, Math.cos(angle), Math.sin(angle)];
  const grown = (words ?? []).map(({ x0, y0, x1, y1 }) => {
    const margin = Math.max(2, WORD_MARGIN * (y1 - y0));
    return { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin };
  });
  return (x: number, y: number) => {
    const u = cx + (x - cx) * cos - (y - cy) * sin;
    const v = cy + (x - cx) * sin + (y - cy) * cos;
    return grown.some((w) => u >= w.x0 && u <= w.x1 && v >= w.y0 && v <= w.y1);
  };
}

/**
 * `read`, telling ink from paper by one grey for the whole page (Otsu), straightened by the tilt already
 * measured.
 */
async function readWithOneGrey(
  worker: TesseractWorker,
  image: ArrayBuffer,
  dpi: number,
  skew: number,
  layout: Tesseract.PSM,
): Promise<Reading> {
  throwIfStopped(worker);
  await worker.setParameters({
    thresholding_method: ONE_GREY,
    tessedit_pageseg_mode: layout,
    // Again: trying the quarter turns may have left half of it.
    user_defined_dpi: String(dpi),
  });
  try {
    return await read(worker, image, { rotateRadians: (skew * Math.PI) / 180 });
  } finally {
    // For this page only. A worker stopped meanwhile takes no more calls.
    if (!stopped.has(worker))
      await worker.setParameters({
        thresholding_method: PAPER_AROUND,
        tessedit_pageseg_mode: Tesseract.PSM.AUTO,
      });
  }
}

/** The share of `first`'s words that `second` has too, in the same order (longest common subsequence). */
export function wordsInOrder(first: string, second: string): number {
  const [a, b] = [first, second].map((text) => text.split(/\s+/).filter(Boolean)) as [string[], string[]];
  if (!a.length) return 1;
  let previous = new Uint32Array(b.length + 1);
  let current = new Uint32Array(b.length + 1);
  for (const word of a) {
    for (let j = 1; j <= b.length; j++)
      current[j] =
        word === b[j - 1] ? (previous[j - 1] ?? 0) + 1 : Math.max(previous[j] ?? 0, current[j - 1] ?? 0);
    [previous, current] = [current, previous];
  }
  return (previous[b.length] ?? 0) / a.length;
}

/** The quarter turn (clockwise) in which Tesseract trusts a quick reading of the page most. */
async function likelyRotation(worker: TesseractWorker, image: ArrayBuffer, dpi: number): Promise<Rotation> {
  const halve = dpi >= 1.5 * TURN_TEST_DPI;
  const small = halve ? await halveImage(image) : image;
  throwIfStopped(worker);
  await worker.setParameters({ user_defined_dpi: String(Math.round(halve ? dpi / 2 : dpi)) });
  let best: { rotation: Rotation; confidence: number } = { rotation: 0, confidence: -1 };
  for (const rotation of [0, 90, 180, 270] as const) {
    const turned = rotation ? await turnImage(small, rotation) : small;
    throwIfStopped(worker);
    // Text only: no layer is built for these readings.
    const { data } = await worker.recognize(turned as unknown as Tesseract.ImageLike, {}, { text: true });
    // A turn in which nothing is read is not the page's, whatever confidence comes with it (see recognize).
    const confidence = wordCount(data.text ?? '') ? (data.confidence ?? 0) : 0;
    if (confidence > best.confidence) best = { rotation, confidence };
  }
  return best.rotation;
}

/** Read the page as it is, straightened when its text is tilted (ADR 6, ADR 16). */
async function readStraightened(worker: TesseractWorker, image: ArrayBuffer, dpi: number): Promise<Reading> {
  // Each check and the call after it happen in one go: nothing can stop the worker in between.
  throwIfStopped(worker);
  // Tell Tesseract the real resolution: it sizes the text layer and tunes layout analysis by it.
  await worker.setParameters({ user_defined_dpi: String(dpi) });
  throwIfStopped(worker);
  // Deskew (ADR 6): Tesseract measures the text's tilt during layout analysis and, from ~0.3 degrees
  // up, reads a copy of the image rotated straight (same size, around its centre). Only that copy is
  // turned; the page image in the PDF never is. Straight pages cost nothing extra: the layout found
  // while measuring is reused.
  const first = await read(worker, image, { rotateAuto: true });
  if (wordCount(first.text) >= FEW_WORDS) return first;
  // Tesseract finds the tilt from text edges that line up down the page, searching only ~4 degrees
  // either side of vertical. On steeper pages it finds none, reads the page as straight, and drops
  // the tilted lines: no text at all (ADR 16). Measure the tilt from the text lines themselves and,
  // if that finds one Tesseract missed, read a copy turned straight by it. Only near-empty pages
  // pay for this; on a blank page the measurement finds no ink and stops there.
  const pixels = renderedPixels(image);
  if (!pixels) return first;
  const estimate = await estimateSkew(pixels, dpi, yieldToMain);
  let best = first;
  let straight: Straightening = { rotateAuto: true };
  if (
    estimate &&
    estimate.confidence >= MIN_SKEW_CONFIDENCE &&
    Math.abs(estimate.degrees - first.skew) >= MIN_SKEW_DIFFERENCE
  ) {
    straight = { rotateRadians: (estimate.degrees * Math.PI) / 180 };
    best = better(await read(worker, image, straight), best);
    if (wordCount(best.text) >= FEW_WORDS) return best;
  }
  // Still next to nothing. If the page has marks the size of writing, its ink may be too faint for
  // Tesseract to tell from the paper (pencil, a worn ribbon, a light copy): read it once more, taking
  // fainter ink for ink, and keep that reading as a straightened one is kept (ADR 57). Blank pages
  // have no such marks and stop here. Counting them only helps, so a page it fails on (out of memory
  // on a huge one) is left as read.
  const marks = await marksOfWriting(pixels, dpi, yieldToMain).catch(() => 0);
  if (marks < MIN_MARKS_OF_WRITING) return best;
  const faint = await readFaintInk(worker, image, straight);
  if (faint.text.replace(/\s/g, '').length >= MIN_CHARACTERS_PER_MARK * marks) best = better(faint, best);
  // Marks in rows, and still not a word: said, so that someone looks at the page.
  const lines = estimate !== null && estimate.confidence >= MIN_LINES_CONFIDENCE;
  return lines && !best.text.trim() ? { ...best, unreadInk: true } : best;
}

/** How the copy Tesseract reads is turned straight: by its own measurement, or by ours (ADR 16). */
type Straightening = { rotateAuto: true } | { rotateRadians: number };

/** A second reading replaces the one before it only with more words that Tesseract trusts (ADR 16). */
const better = (second: Reading, first: Reading): Reading =>
  wordCount(second.text) > wordCount(first.text) && second.confidence >= MIN_RETRY_CONFIDENCE
    ? second
    : first;

/** `read`, with ink taken from much closer to the paper's grey (ADR 57). */
async function readFaintInk(
  worker: TesseractWorker,
  image: ArrayBuffer,
  rotation: Straightening,
): Promise<Reading> {
  throwIfStopped(worker);
  await worker.setParameters({ thresholding_kfactor: FAINT_INK_KFACTOR });
  try {
    return await read(worker, image, rotation);
  } finally {
    // For this page only. A worker stopped meanwhile takes no more calls.
    if (!stopped.has(worker)) await worker.setParameters({ thresholding_kfactor: INK_KFACTOR });
  }
}

async function read(worker: TesseractWorker, image: ArrayBuffer, rotation: Straightening): Promise<Reading> {
  // The worker may have been stopped while this page waited (e.g. while its tilt was measured).
  throwIfStopped(worker);
  // Tesseract.js wraps an ArrayBuffer as is (its typings omit it), then copies it to its worker, so
  // the same bytes can be read again. A Blob it would first read back with FileReader, which fails in
  // WebKit for very large pages.
  const { data } = await worker.recognize(
    image as unknown as Tesseract.ImageLike,
    { pdfTextOnly: true, ...rotation },
    { text: true, pdf: true, tsv: true },
  );
  if (!data.pdf) throw new Error('Tesseract returned no text layer');
  const text = data.text ?? '';
  const written = new Uint8Array(data.pdf);
  // Right-to-left words come out of Tesseract mirrored, and viewers copy them backwards (ADR 30).
  const layerPdf = await readableRightToLeft(written, text, arabicMarks.has(worker));
  // A layer that could not be rewritten keeps its English marks: then so do the text and the words.
  const correct = arabicMarks.has(worker) && layerPdf !== written ? withArabicMarks : (read: string) => read;
  return {
    text: correct(text),
    layerPdf,
    confidence: data.confidence ?? 0,
    // The angle the copy Tesseract read was turned by: its own measurement, or the one passed in.
    skew: ((data.rotateRadians ?? 0) * 180) / Math.PI,
    rotation: 0,
    unreadInk: false,
    ...readWords(data.tsv, correct),
  };
}

/**
 * The words and where they are, from Tesseract's tab-separated output: half the cost of tesseract.js's `blocks`, which
 * lists every character and its alternatives too. A row's columns: level (5 is a word), page, block,
 * paragraph, line, word, left, top, width, height, confidence, text. A line that came out empty is listed
 * as a word of spaces as large as the line, or as several lines: not a word, but a sign of missed ones.
 */
function readWords(
  tsv: string | null,
  correct: (text: string) => string,
): Pick<Reading, 'words' | 'emptyLines'> {
  if (!tsv) return { words: null, emptyLines: 0 };
  const words: NonNullable<Reading['words']> = [];
  let emptyLines = 0;
  for (const row of tsv.split('\n')) {
    if (!row.startsWith('5\t')) continue;
    const columns = row.split('\t');
    const text = correct(columns.slice(11).join('').trim());
    if (!text) {
      emptyLines++;
      continue;
    }
    const [x0 = 0, y0 = 0, width = 0, height = 0, confidence = 0] = columns.slice(6, 11).map(Number);
    words.push({ text, confidence, x0, y0, x1: x0 + width, y1: y0 + height });
  }
  return { words, emptyLines };
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
