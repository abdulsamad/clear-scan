// Offering the installed app (ADR 75): one quiet line on a finished card, on phones and tablets, and a link in
// the footer wherever the browser can install. Asked once. Nothing is counted or sent.

import type { Summary } from './summary';

/** Chromium's event, not in TypeScript's DOM types. `prompt()` needs a tap and works once per event. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Applies a change to a card, gliding its parts to their new places where that is possible. */
type Change = (update: () => void) => void;

/** Brand-neutral storage key (invariant 6). */
export const ASKED_KEY = 'install-asked';
/** The browser says the download has started first. */
const SHOW_AFTER = 1500;

export function wasAsked(): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) !== null;
  } catch {
    return false; // storage unavailable
  }
}

export function rememberAsked(): void {
  try {
    localStorage.setItem(ASKED_KEY, '1');
  } catch {
    // not persisted; still asked only once in this visit
  }
}

/** Whether a file came out well enough to ask after it: it has text, and its card sends nobody to check a page. */
export function readWell(
  summary: Pick<Summary, 'read' | 'kept' | 'lowPages' | 'failedPages' | 'unreadPages'>,
): boolean {
  if (!summary.read && !summary.kept) return false; // nothing but blank pages
  return !summary.lowPages.length && !summary.failedPages.length && !summary.unreadPages.length;
}

/**
 * Starts listening for the browser's offer to install, which can come long before a file is finished, and
 * wires the footer's `link`. Returns what puts the question under a finished card's `actions`.
 */
export function initInstall(
  link: HTMLButtonElement,
  template: HTMLTemplateElement,
): (actions: HTMLElement, change: Change) => void {
  const handheld = matchMedia('(pointer: coarse)');
  let offered: InstallEvent | null = null;
  let asked = false;
  /** Ends the question on the card, if it is there: with `added`, or by taking it away. */
  let settle: (added: boolean) => void = () => {};

  const hold = (event: InstallEvent | null): void => {
    offered = event;
    link.hidden = !event;
  };

  addEventListener('beforeinstallprompt', (event) => {
    if (matchMedia('(display-mode: standalone)').matches) return;
    // Holds back Chrome's own bar on a phone. A desktop keeps its icon in the address bar.
    if (handheld.matches) event.preventDefault();
    hold(event as InstallEvent);
  });
  addEventListener('appinstalled', () => {
    hold(null);
    settle(true); // from the browser's own menu too
  });

  async function install(): Promise<void> {
    const event = offered;
    if (!event) return;
    offered = null;
    let added = false;
    try {
      await event.prompt();
      added = (await event.userChoice).outcome === 'accepted';
    } catch {
      // the browser wouldn't ask: as a no
    }
    if (added) link.hidden = true;
    else {
      asked = true;
      rememberAsked();
      // Chromium offers again right after a no: hidden only if it doesn't, so the link keeps its focus.
      setTimeout(() => (link.hidden = !offered), 1000);
    }
    settle(added);
  }
  link.addEventListener('click', () => void install());

  return (actions, change) => {
    if (!offered || !handheld.matches || asked || wasAsked()) return;
    asked = true;
    const line = template.content.firstElementChild?.cloneNode(true) as HTMLElement;
    const q = <T extends HTMLElement>(selector: string) => line.querySelector(selector) as T;
    const text = q('.hint-text');
    const buttons = [q<HTMLButtonElement>('.install-add'), q<HTMLButtonElement>('.install-no')] as const;

    settle = (added) => {
      settle = () => {};
      change(() => {
        const focused = line.contains(document.activeElement);
        if (added) {
          text.textContent = 'Added. Open it from your home screen next time.';
          line.classList.remove('waiting');
          for (const button of buttons) button.remove();
        } else line.remove();
        if (focused)
          [...actions.querySelectorAll<HTMLElement>('a, button')].at(-1)?.focus({ preventScroll: true });
      });
    };
    buttons[0].addEventListener('click', () => void install());
    buttons[1].addEventListener('click', () => settle(false));

    // Its room opens with the tap on the download, above it, so nothing moves under a thumb when it shows.
    line.classList.add('waiting');
    change(() => actions.after(line));
    setTimeout(() => {
      if (!line.classList.contains('waiting')) return; // installed meanwhile, and says so
      if (!offered) return settle(false);
      rememberAsked();
      line.classList.remove('waiting');
      // A live region is read out when its text changes while it can be seen.
      setTimeout(() => text.replaceChildren(text.textContent), 100);
    }, SHOW_AFTER);
  };
}
