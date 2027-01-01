// The one-line questions on a finished card: the installed app (ADR 75) and a star (ADR 78). Each is asked once in
// this browser, under the card's buttons, without moving what is on screen.

/** Applies a change to a card, gliding its parts to their new places where that is possible. */
export type Change = (update: () => void) => void;

/** The browser says the download has started first. */
const SHOW_AFTER = 1500;

export function wasAsked(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false; // storage unavailable
  }
}

export function rememberAsked(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    // not persisted; still asked only once in this visit
  }
}

/**
 * Puts `line` under `actions`. Its room opens with the tap on the download, above it, so nothing moves under a
 * thumb when the line shows a moment later, if `ready` still says so.
 */
export function showLine(
  line: HTMLElement,
  actions: HTMLElement,
  change: Change,
  ready: () => boolean,
): void {
  line.classList.add('waiting');
  change(() => actions.after(line));
  setTimeout(() => {
    if (!line.classList.contains('waiting') || !ready()) return; // answered meanwhile, or no longer wanted
    line.classList.remove('waiting');
    // A live region is read out when its text changes while it can be seen.
    const text = line.querySelector('.hint-text');
    setTimeout(() => text?.replaceChildren(text.textContent ?? ''), 100);
  }, SHOW_AFTER);
}

/** Answers `line` with `update`, which takes away what may have the focus: it goes to the last of the buttons above. */
export function answerLine(
  line: HTMLElement,
  actions: HTMLElement,
  change: Change,
  update: () => void,
): void {
  change(() => {
    const focused = line.contains(document.activeElement);
    update();
    if (focused)
      [...actions.querySelectorAll<HTMLElement>('a, button')].at(-1)?.focus({ preventScroll: true });
  });
}
