// The headline's story (ADR 77): its letters are stamped crooked and smudged, like a bad scan; a light passes and
// each snaps straight; then the marked word is selected. It is told by copies laid over the headline, which is
// hidden meanwhile and never changed, so what is at rest is the headline itself. The copies are drawn by CSS from
// `data-text`, so nothing is read out or found twice. Only transforms and opacity move, on one clock.
import './styles/headline.css';

/** How long the plain headline is shown: before the first telling, and between the two. */
const FIRST_REST_MS = 2000;
const REST_MS = 7000;

/** When things happen in a telling, in ms. It stays under five seconds (WCAG 2.2.2). */
const STAMPS_FROM = 300;
const STAMP_EVERY = 38;
const STAMP = 150;
const STUDY = 450;
const LIGHT = 1450;
const SNAP = 520;
const SELECT = 700;

type Step = [at: number, frame: Keyframe, easing?: string];

const spread = (range: number) => (Math.random() - 0.5) * range;

/** Out of line, tilted and a little off in size, in em so it suits every headline size. One in five goes further. */
function crooked(): string {
  const far = Math.random() < 0.2 ? 2 : 1;
  const x = spread(0.3 * far).toFixed(3);
  const y = spread(0.5 * far).toFixed(3);
  return `translate(${x}em, ${y}em) rotate(${spread(48 * far).toFixed(1)}deg) scale(${(1 + spread(0.24)).toFixed(3)})`;
}

/** Each letter of `root` and its box. A range measures it where the browser set it, kerning included. */
function lettersOf(root: HTMLElement) {
  const letters: { text: string; box: DOMRect; colour: string; marked: boolean }[] = [];
  const mark = root.querySelector('mark');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement ?? root;
    const marked = mark?.contains(parent) ?? false;
    const colour = getComputedStyle(marked ? root : parent).color;
    for (let i = 0; i < node.data.length; i++) {
      const text = node.data.charAt(i);
      if (!text.trim()) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      letters.push({ text, box: range.getBoundingClientRect(), colour, marked });
    }
  }
  return letters;
}

/** Lays the copies over `h1` and plays them once. Returns what takes them away, at the end or before. */
function tell(h1: HTMLElement, mark: HTMLElement, onEnd: () => void): () => void {
  const style = getComputedStyle(h1);
  const token = (name: string) => style.getPropertyValue(name).trim() || 'ease';
  const [out, inOut, snap] = [token('--ease-out'), token('--ease-in-out'), token('--ease-snap')];
  const frame = h1.getBoundingClientRect();
  const letters = lettersOf(h1);
  const lit = STAMPS_FROM + letters.length * STAMP_EVERY + STAMP + STUDY;
  const picking = lit + LIGHT + SNAP;
  const total = picking + SELECT;

  const story = document.createElement('div');
  story.className = 'story';
  story.ariaHidden = 'true';
  story.style.fontSize = style.fontSize;
  const place = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
    Object.assign(el.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
  };
  place(story, h1.offsetLeft, h1.offsetTop, frame.width, frame.height);

  const add = (name: string, parent: HTMLElement = story, text?: string) => {
    const el = document.createElement('span');
    el.className = name;
    if (text) el.dataset.text = text;
    parent.append(el);
    return el;
  };
  const play = (el: HTMLElement, steps: Step[]) => {
    const frames = steps.map(([at, keyframe, easing = 'linear']) => ({
      ...keyframe,
      easing,
      offset: at / total,
    }));
    const last = steps.at(-1);
    if (last && last[0] < total) frames.push({ ...last[1], easing: 'linear', offset: 1 });
    return el.animate(frames, { duration: total, fill: 'both' });
  };

  const word = mark.getBoundingClientRect();
  const right = Math.max(...letters.map(({ box }) => box.right)) - frame.left;
  for (const [i, { text, box, colour, marked }] of letters.entries()) {
    const [x, y] = [box.left - frame.left, box.top - frame.top];
    const [clean, smudged] = [add('letter', story, text), add('letter smudged', story, text)];
    clean.style.color = colour;
    for (const el of [clean, smudged]) place(el, x, y, box.width, box.height);
    const bent = crooked();
    const struck = STAMPS_FROM + i * STAMP_EVERY;
    const cleaned = lit + (x / right) * LIGHT;
    // A marked letter is gone once the selection has passed it, or its edges would show around the blue one.
    const selected = picking + SELECT * (0.35 + (0.4 * (box.right - word.left)) / word.width);
    play(clean, [
      [0, { opacity: marked ? 0 : 1, transform: 'none' }],
      [STAMPS_FROM / 2, { opacity: 1, transform: 'none' }],
      [struck, { opacity: 1, transform: 'none' }],
      [struck + STAMP / 2, { opacity: 0, transform: 'none' }],
      [struck + STAMP / 2, { opacity: 0, transform: bent }],
      [cleaned, { opacity: 0, transform: bent }, snap],
      [cleaned + SNAP, { opacity: 1, transform: 'none' }],
      ...(marked
        ? ([
            [selected, { opacity: 1, transform: 'none' }],
            [selected + 100, { opacity: 0, transform: 'none' }],
          ] satisfies Step[])
        : []),
    ]);
    play(smudged, [
      [0, { opacity: 0, transform: `${bent} scale(1.7)` }],
      [struck, { opacity: 0, transform: `${bent} scale(1.7)` }, out],
      [struck + STAMP, { opacity: 0.8, transform: bent }],
      [cleaned, { opacity: 0.8, transform: bent }, snap],
      [cleaned + SNAP, { opacity: 0, transform: 'none' }],
    ]);
  }

  const beam = add('beam');
  play(beam, [
    [0, { opacity: 0, transform: 'none' }],
    [lit - 150, { opacity: 0, transform: 'none' }],
    [lit, { opacity: 1, transform: 'none' }],
    [lit + LIGHT, { opacity: 1, transform: `translateX(${right}px)` }],
    [lit + LIGHT + 200, { opacity: 0, transform: `translateX(${right * 1.06}px)` }],
  ]);

  // The selection as the headline shows it. Two boxes slide against each other: the outer one clips, the inner one
  // moves back by as much and seems to stand still, so the wipe redraws nothing.
  const selection = add('selection');
  place(selection, word.left - frame.left, word.top - frame.top, word.width, word.height);
  const slide = (from: string): Step[] => [
    [0, { opacity: 1, transform: 'none' }, out],
    [STAMPS_FROM, { opacity: 0, transform: 'none' }],
    [STAMPS_FROM, { opacity: 0, transform: from }],
    [picking - 1, { opacity: 0, transform: from }],
    [picking, { opacity: 1, transform: from }, inOut],
    [total, { opacity: 1, transform: 'none' }],
  ];
  const picked = add('picked', selection);
  play(picked, slide('translateX(-100%)'));
  play(add('picked-word', picked, mark.textContent), slide('translateX(100%)'));
  play(add('handle first', selection), slide('none'));
  const end = play(add('handle last', selection), slide('translateX(-100%)'));

  (h1.parentElement ?? h1).append(story);
  h1.classList.add('told');
  const stop = () => {
    end.onfinish = null;
    story.remove();
    h1.classList.remove('told');
  };
  end.onfinish = () => {
    stop();
    onEnd();
  };
  return stop;
}

/**
 * Tells it `times` times while the headline is on screen, then leaves it still. The first file ends it: `jobs` is the
 * list their cards go in.
 */
export function playHeadline(h1: HTMLElement, mark: HTMLElement, jobs: HTMLElement, times: number): void {
  const used = () => jobs.querySelector('.job') !== null;
  if (used()) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let onScreen = false;
  let told = 0;
  let next = 0;
  let stop = () => {};

  const rest = (ms: number) => {
    clearTimeout(next);
    stop();
    if (onScreen && told < times) next = window.setTimeout(start, ms);
  };
  const start = () => {
    if (reduced.matches) return;
    told++; // counted even if it is cut short
    stop = tell(h1, mark, () => rest(REST_MS));
  };

  const visible = new IntersectionObserver(([entry]) => {
    onScreen = entry?.isIntersecting ?? false;
    rest(FIRST_REST_MS);
  });
  visible.observe(mark);
  // The copies are placed for one width. A phone's address bar changes only the height.
  let width = innerWidth;
  const resized = () => {
    if (innerWidth === width) return;
    width = innerWidth;
    rest(FIRST_REST_MS);
  };
  addEventListener('resize', resized);
  const files = new MutationObserver(() => {
    if (!used()) return;
    onScreen = false;
    rest(0);
    visible.disconnect();
    files.disconnect();
    removeEventListener('resize', resized);
  });
  files.observe(jobs, { childList: true });
}
