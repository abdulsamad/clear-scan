// Puts the letters of hidden OCR text over the print they stand for (ADR 74).
//
// An OCR's font has no shapes and gives every letter one width, so pdf.js lays its words out in a monospaced font,
// stretched to the width the file states. That width is short of the print (Tesseract counts the space after a
// word as part of it), older layers hold a whole line in one piece, and some are set as tall as the space between
// lines. Text found was marked beside the print. The page's own ink says where its words are, so it is asked.

const MONOSPACE = 'monospace';
const PROPORTIONAL = ['serif', 'sans-serif'] as const;

/** The width of a text in a font, at a font size of 1. */
export type Measure = (text: string, family: string) => number;

/** From where to where something reaches along a line. */
export type Extent = readonly [from: number, to: number];

export interface Word {
  readonly text: string;
  readonly width: number;
}

/** The parts of a line with print in them: columns of ink, joined over gaps no wider than `joined`. */
export function inkExtents(columns: ArrayLike<boolean | number>, joined = 0): Extent[] {
  const extents: [number, number][] = [];
  for (let x = 0; x < columns.length; x++) {
    if (!columns[x]) continue;
    const last = extents.at(-1);
    if (last && x - last[1] <= joined) last[1] = x + 1;
    else extents.push([x, x + 1]);
  }
  return extents;
}

/**
 * Which stretch of ink each word of a line is: the split at gaps in the ink that leaves every word nearest to the
 * width its letters have (`natural`), wider gaps first, as between words. Null when no split comes close, as over a
 * picture or for text that isn't what is printed there.
 */
export function splitLine(ink: readonly Extent[], natural: readonly number[]): Extent[] | null {
  const words = natural.length;
  const parts = ink.length;
  if (!words || parts < words) return null;
  const inked = ink.reduce((sum, [from, to]) => sum + to - from, 0);
  const all = natural.reduce((sum, width) => sum + width, 0);
  if (!(all > 0)) return null;
  const [start, end] = [(ink[0] as Extent)[0], (ink.at(-1) as Extent)[1]];
  // The print's size: its words fill more than their ink and less than the whole line.
  const scale = (inked + (end - start)) / 2 / all;
  const cost = (word: number, from: number, to: number) => {
    const expected = (natural[word] as number) * scale;
    const width = (ink[to] as Extent)[1] - (ink[from] as Extent)[0];
    return (width - expected) ** 2 / (expected * scale);
  };
  const gap = (part: number) => ((ink[part] as Extent)[0] - (ink[part - 1] as Extent)[1]) / scale;
  // best[p]: the least cost of the words so far ending with part p; from[w][p]: where word w then starts.
  let best = ink.map((_, p) => cost(0, 0, p));
  const from: number[][] = [];
  for (let w = 1; w < words; w++) {
    const next = new Array<number>(parts).fill(Number.POSITIVE_INFINITY);
    const starts = new Array<number>(parts).fill(-1);
    for (let p = w; p < parts; p++) {
      for (let first = w; first <= p; first++) {
        const total = (best[first - 1] as number) + cost(w, first, p) - gap(first);
        if (total < (next[p] as number)) [next[p], starts[p]] = [total, first];
      }
    }
    best = next;
    from.push(starts);
  }
  const split: Extent[] = [];
  let last = parts - 1;
  for (let w = words - 1; w >= 0; w--) {
    const first = w ? (from[w - 1]?.[last] ?? -1) : 0;
    if (first < 0) return null;
    split.unshift([(ink[first] as Extent)[0], (ink[last] as Extent)[1]]);
    last = first - 1;
  }
  const close = split.every(([a, b], w) => {
    const [width, expected] = [b - a, (natural[w] as number) * scale];
    return Math.abs(width - expected) < Math.max(0.35 * expected, 0.45 * scale);
  });
  return close ? split : null;
}

/** How a font's own widths compare with the words': the middle of how far they are stretched, and how unevenly. */
function stretch(
  words: readonly Word[],
  family: string,
  measure: Measure,
): { middle: number; spread: number } {
  const ratios = words
    .map(({ text, width }) => ({ ratio: width / measure(text, family), width }))
    .filter(({ ratio }) => Number.isFinite(ratio) && ratio > 0)
    .sort((a, b) => a.ratio - b.ratio);
  const total = ratios.reduce((sum, { width }) => sum + width, 0);
  let passed = 0;
  const middle = ratios.find(({ width }) => (passed += width) >= total / 2)?.ratio ?? 1;
  const spread = ratios.reduce((sum, { ratio, width }) => sum + Math.abs(ratio / middle - 1) * width, 0);
  return { middle, spread: total ? spread / total : 0 };
}

/** The font whose letters fit the widths of the words best (typewritten pages stay monospaced), and its size. */
export function fittingFont(words: readonly Word[], measure: Measure): { family: string; size: number } {
  const telling = words.filter(({ text }) => text.length > 1);
  const [best] = [...PROPORTIONAL, MONOSPACE]
    .map((family) => ({ family, ...stretch(telling, family, measure) }))
    .sort((a, b) => a.spread - b.spread);
  return telling.length && best ? { family: best.family, size: best.middle } : { family: MONOSPACE, size: 1 };
}

/** A page's size before its /Rotate, and that. */
interface PageShape {
  readonly width: number;
  readonly height: number;
  readonly turn: number;
}

/** The page seen level with text at an angle: where it starts along and across that text, and its size there. */
interface Frame {
  readonly cos: number;
  readonly sin: number;
  readonly along: number;
  readonly across: number;
  readonly width: number;
  readonly height: number;
}

function frameAt(degrees: number, { width, height }: PageShape): Frame {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ] as const;
  const along = corners.map(([x, y]) => x * cos + y * sin);
  const across = corners.map(([x, y]) => y * cos - x * sin);
  const [left, top] = [Math.min(...along), Math.min(...across)];
  return {
    cos,
    sin,
    along: left,
    across: top,
    width: Math.max(...along) - left,
    height: Math.max(...across) - top,
  };
}

/** The print in a band of the page, in points along it, or null where there is none to tell. */
type Ink = (left: number, top: number, right: number, bottom: number) => Extent[] | null;

const MEASURED_AT = 100;
/** A page's text runs at one angle or a few; each takes a copy of the page to look for its ink. */
const MAX_ANGLES = 3;
/** Hebrew, Arabic and the scripts beside them, whose words stand the other way round on the line than in its text. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** How much of its size a line's print reaches above and below the baseline, commas included. */
const [ABOVE, BELOW] = [0.7, 0.12];

/** The ink of a page drawn level with text that runs at `frame`'s angle, in points along and across that text. */
function inkOf(image: HTMLImageElement, frame: Frame, page: PageShape): Ink | null {
  const scale = image.naturalWidth / (page.turn % 180 ? page.height : page.width);
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [Math.ceil(frame.width * scale), Math.ceil(frame.height * scale)];
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context || !canvas.width || !canvas.height) return null;
  const { cos, sin, along, across } = frame;
  // From the image to the page before its /Rotate, then to the frame.
  const { width: w, height: h } = page;
  const unturned: Record<number, number[]> = {
    90: [0, -1, 1, 0, 0, h],
    180: [-1, 0, 0, -1, w, h],
    270: [0, 1, -1, 0, w, 0],
  };
  context.setTransform(
    new DOMMatrix([scale, 0, 0, scale, 0, 0])
      .multiply(new DOMMatrix([cos, -sin, sin, cos, -along, -across]))
      .multiply(new DOMMatrix(unturned[page.turn] ?? [1, 0, 0, 1, 0, 0]))
      .scale(1 / scale),
  );
  context.drawImage(image, 0, 0);
  return (left, top, right, bottom) => {
    const pixel = (points: number, start: number) => Math.max(0, Math.round((points - start) * scale));
    const [x, y] = [pixel(left, along), pixel(top, across)];
    const width = Math.min(canvas.width, pixel(right, along)) - x;
    const height = Math.min(canvas.height, pixel(bottom, across)) - y;
    if (width < 2 || height < 2) return null;
    const { data } = context.getImageData(x, y, width, height);
    const light = new Uint8Array(width * height);
    for (let i = 0; i < light.length; i++)
      light[i] = ((data[4 * i] ?? 0) * 77 + (data[4 * i + 1] ?? 0) * 150 + (data[4 * i + 2] ?? 0) * 29) >> 8;
    // Most of a line is paper, whichever of the two is the darker.
    const sorted = light.slice().sort();
    const paper = sorted[sorted.length >> 1] as number;
    const rare = sorted.length * 0.02;
    const [dark, bright] = [
      sorted[Math.floor(rare)] as number,
      sorted[Math.floor(sorted.length - 1 - rare)] as number,
    ];
    const contrast = Math.max(paper - dark, bright - paper);
    if (contrast < 40) return null;
    const columns = new Array<boolean>(width).fill(false);
    const needed = Math.max(1, Math.round(height * 0.06));
    for (let column = 0; column < width; column++) {
      let inked = 0;
      for (let row = 0; row < height; row++)
        if (Math.abs((light[row * width + column] as number) - paper) > contrast * 0.45) inked++;
      columns[column] = inked >= needed;
    }
    return inkExtents(columns, 1).map(([a, b]): Extent => [along + (x + a) / scale, along + (x + b) / scale]);
  };
}

/** A run of text of the layer, in points: where it starts along its line, and its baseline across it. */
interface Run {
  readonly span: HTMLElement;
  readonly text: string;
  readonly frame: Frame;
  readonly ink: Ink | null;
  readonly left: number;
  readonly baseline: number;
  readonly size: number;
  readonly width: number;
}

/** A piece of text and where it goes. */
interface Piece extends Word {
  readonly run: Run;
  readonly left: number;
}

/**
 * Lay the monospaced text of a finished pdf.js layer out anew over the page's print. `image` is the page as shown;
 * without one, or where its ink doesn't tell, words keep the places the file gives them. The text stays the same.
 */
export function fitLetters(
  layer: HTMLElement,
  page: { width: number; height: number },
  image: HTMLImageElement | null,
): void {
  const spans = [...layer.querySelectorAll<HTMLElement>('span:not(.markedContent)')].filter(
    (span) => span.style.fontFamily.includes(MONOSPACE) && span.textContent,
  );
  const canvas = document.createElement('canvas').getContext('2d');
  const own = spans[0]?.style.fontFamily;
  if (!own || !canvas) return;
  const setFont = (family: string) => {
    canvas.font = `${MEASURED_AT}px ${family === MONOSPACE ? own : family}`;
  };
  const measure: Measure = (text, family) => {
    setFont(family);
    return canvas.measureText(text).width / MEASURED_AT;
  };
  /** Where the baseline is in a line as tall as the font size: as pdf.js reckons it, and as browsers draw it. */
  const baselineOf = (family: string) => {
    setFont(family);
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = canvas.measureText('');
    return up
      ? { reckoned: up / (up + down), drawn: 0.5 + (up - down) / MEASURED_AT / 2 }
      : { reckoned: 0.8, drawn: 0.8 };
  };

  const turn = Number(layer.dataset.mainRotation ?? 0) % 360;
  // The layer is laid out on the page as it is before its /Rotate; only the image is turned.
  const [pageWidth, pageHeight] = turn % 180 ? [page.height, page.width] : [page.width, page.height];
  const shape: PageShape = { width: pageWidth, height: pageHeight, turn };
  const angles = new Map<number, { frame: Frame; ink: Ink | null }>();
  const seenAt = (degrees: number) => {
    const key = Math.round(degrees) % 360; // a tilt of less than that stays within a line's height
    let seen = angles.get(key);
    if (!seen) {
      const frame = frameAt(key, shape);
      seen = { frame, ink: image && angles.size < MAX_ANGLES ? inkOf(image, frame, shape) : null };
      angles.set(key, seen);
    }
    return seen;
  };
  const reckoned = baselineOf(MONOSPACE).reckoned;
  const runs = spans.map((span): Run => {
    const { style } = span;
    const text = span.textContent ?? '';
    const size = Number.parseFloat(style.getPropertyValue('--font-height')) || 0;
    const { frame, ink } = seenAt(Number.parseFloat(style.getPropertyValue('--rotate')) || 0);
    const x = (Number.parseFloat(style.left) / 100) * pageWidth;
    const y = (Number.parseFloat(style.top) / 100) * pageHeight;
    return {
      span,
      text,
      frame,
      ink,
      size,
      left: x * frame.cos + y * frame.sin,
      baseline: y * frame.cos - x * frame.sin + size * reckoned,
      width: measure(text, MONOSPACE) * size * Number(style.getPropertyValue('--scale-x') || 1),
    };
  });

  const printed = runs.filter((run) => run.text.trim() && run.size > 0);
  /** The words of a run, each where its ink is; the run as it stands where that can't be told. */
  const place = (run: Run, next: Run | undefined): Piece[] => {
    const whole = [{ run, text: run.text, left: run.left, width: run.width }];
    if (!run.ink) return whole;
    const parts = run.text.split(/(\s+)/).filter(Boolean);
    const words = parts.filter((part) => part.trim());
    if (words.length > 1 && RIGHT_TO_LEFT.test(run.text)) return whole;
    const follows =
      next?.frame === run.frame &&
      Math.abs(next.baseline - run.baseline) < run.size / 2 &&
      next.left > run.left;
    // Up to the next word, but no further than the space Tesseract counts in could have cost it.
    const missing = run.width / [...run.text.trim()].length;
    const right = Math.min(
      follows ? next.left : Number.POSITIVE_INFINITY,
      run.left + run.width + missing * 1.5,
    );
    const before = words.length > 1 ? run.size * 0.1 : 0;
    const { left, baseline, size } = run;
    const extents = run.ink(left - before, baseline - ABOVE * size, right, baseline + BELOW * size);
    if (!extents?.length) return whole;
    if (words.length === 1) {
      const width = (extents.at(-1) as Extent)[1] - left;
      return width > run.width * 0.8 ? [{ ...(whole[0] as Piece), width }] : whole;
    }
    const at = splitLine(
      extents,
      words.map((word) => measure(word, 'serif')),
    );
    if (!at) return whole;
    let word = 0;
    return parts.map((text) => {
      const [a, b] = text.trim()
        ? (at[word++] as Extent)
        : [at[word - 1]?.[1] ?? run.left, at[word]?.[0] ?? right];
      return { run, text, left: a, width: Math.max(0, b - a) };
    });
  };
  const placed = new Map(printed.map((run, i) => [run, place(run, printed[i + 1])]));

  // One font for the page, and the size of its print, which is not always the size the text is set in.
  const sizes = new Map<Piece, number>();
  const words = [...placed.values()].flat().filter(({ text }) => text.trim());
  for (const piece of words) sizes.set(piece, piece.width / piece.run.size);
  const fit = fittingFont(
    words.map((piece) => ({ text: piece.text, width: sizes.get(piece) ?? 0 })),
    measure,
  );
  const size = fit.size < 0.8 ? fit.size : 1;
  const drawn = baselineOf(fit.family).drawn;

  const lay = (span: HTMLElement, { run, text, left, width }: Piece) => {
    const height = run.size * size;
    const natural = measure(text, fit.family) * height;
    if (!(natural > 0) || !(width >= 0)) return;
    const { style } = span;
    const { cos, sin } = run.frame;
    const top = run.baseline - height * drawn;
    style.left = `${(100 * (left * cos - top * sin)) / pageWidth}%`;
    style.top = `${(100 * (left * sin + top * cos)) / pageHeight}%`;
    style.fontFamily = fit.family === MONOSPACE ? own : fit.family;
    style.setProperty('--font-height', `${height}px`);
    style.setProperty('--scale-x', String(width / natural));
  };
  let end: Piece | undefined;
  for (const [i, run] of runs.entries()) {
    const pieces = placed.get(run);
    if (!pieces) {
      // A space of its own fills what is between the words beside it, so a phrase is marked in one piece.
      const next = placed.get(runs[i + 1] as Run)?.[0];
      const between =
        end &&
        next?.run.frame === run.frame &&
        end.run.frame === run.frame &&
        Math.abs(next.run.baseline - end.run.baseline) < run.size / 2;
      const left = between && end ? end.left + end.width : run.left;
      if (run.size > 0)
        lay(run.span, {
          run,
          text: run.text,
          left,
          width: between && next ? Math.max(0, next.left - left) : run.width,
        });
      continue;
    }
    const others = pieces.slice(1).map((piece) => {
      const span = run.span.cloneNode(false) as HTMLElement;
      span.textContent = piece.text;
      lay(span, piece);
      return span;
    });
    const [first] = pieces;
    if (first && others.length) run.span.textContent = first.text;
    if (first) lay(run.span, first);
    run.span.after(...others);
    end = pieces.at(-1);
  }
}
