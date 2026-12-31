// Pulling a sheet down to close it, as a phone's own sheets do (ADR 72). It follows the finger from where it shows,
// so it can be caught on its way back, and goes on to where the finger was taking it.

/** Let go this share of its height down, it closes; or from anywhere with a flick this fast (pixels per ms). */
const CLOSE_FROM = 0.3;
const FLICK_SPEED = 0.5;
/** Its speed is measured over at least this long, and a finger that rested for longer than that isn't flicking. */
const SPEED_MS = 30;
const REST_MS = 100;

export interface Pull {
  /** A finger came down, which may become a pull. A quick flick is over in two or three moves: this one counts. */
  touch(y: number, time: number): void;
  /** The finger is `y` pixels down the screen; the first call takes hold of the sheet. */
  follow(y: number, time: number): void;
  /** Let go: close, or go back up. `closes: false` only goes back (a second finger, a cancelled touch). */
  release(time: number, closes?: boolean): void;
  readonly on: boolean;
}

/** `close` plays the sheet's own way out, from wherever it was let go. */
export function createPull(sheet: HTMLElement, close: () => void): Pull {
  let grab: number | null = null;
  let by = 0;
  let trail: { y: number; time: number }[] = [];
  return {
    get on() {
      return grab !== null;
    },
    touch(y, time) {
      trail = [{ y, time }];
    },
    follow(y, time) {
      if (sheet.hasAttribute('data-closing')) return;
      if (grab === null) {
        const { transform } = getComputedStyle(sheet);
        grab = y - (transform === 'none' ? 0 : new DOMMatrix(transform).m42);
      }
      by = Math.max(0, y - grab);
      trail = [...trail.slice(-20), { y, time }];
      // Movement goes with reduced motion: the sheet stays, and still closes when let go.
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      sheet.style.transition = 'none';
      sheet.style.transform = `translateY(${by}px)`;
    },
    release(time, closes = true) {
      if (grab === null) return;
      grab = null;
      const last = trail.at(-1);
      const from = trail.filter((at) => last && last.time - at.time >= SPEED_MS).at(-1) ?? trail[0];
      const moving = last && from && last.time > from.time && time - last.time < REST_MS;
      const speed = moving ? (last.y - from.y) / (last.time - from.time) : 0;
      const far = by > sheet.offsetHeight * CLOSE_FROM && speed >= 0; // on its way back up, it stays
      const leaves = closes && (far || speed > FLICK_SPEED);
      // From where it shows: the styles' own transition takes it from there, up or down.
      sheet.style.transition = '';
      getComputedStyle(sheet).transform;
      if (leaves) close();
      sheet.style.transform = '';
    },
  };
}
