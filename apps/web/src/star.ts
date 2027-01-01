// Asking for a star on GitHub (ADR 78): one quiet line on a finished card, once, for people who keep coming back.
// How many files they converted is kept in this browser and never sent.

import { answerLine, type Change, rememberAsked, showLine, wasAsked } from './ask';

/** Brand-neutral storage keys (invariant 6). The first also tells the headline who has used the site (ADR 77). */
export const USED_KEY = 'ocr-used';
export const STAR_KEY = 'star-asked';
/** Files of their own converted before they are asked. */
export const ASK_FROM = 10;

/** How many files of the visitor's own were converted in this browser; 0 without storage, so nobody is asked twice. */
export function filesUsed(): number {
  try {
    return Number.parseInt(localStorage.getItem(USED_KEY) ?? '', 10) || 0;
  } catch {
    return 0;
  }
}

/** Counts one converted file, never the sample. */
export function countUsed(): void {
  try {
    localStorage.setItem(USED_KEY, String(filesUsed() + 1));
  } catch {
    // storage unavailable: the headline's story is told twice next time, and no star is asked for
  }
}

let asked = false;

/** Puts the question under a finished card's `actions`, if it is time and it was never asked. */
export function offerStar(template: HTMLTemplateElement, actions: HTMLElement, change: Change): void {
  if (filesUsed() < ASK_FROM || asked || wasAsked(STAR_KEY)) return;
  asked = true;
  const line = template.content.firstElementChild?.cloneNode(true) as HTMLElement;
  const away = () => answerLine(line, actions, change, () => line.remove());
  // After the click is done with: a link taken off the page during it doesn't open.
  line.querySelector('.star-go')?.addEventListener('click', () => setTimeout(away));
  line.querySelector('.star-no')?.addEventListener('click', away);
  showLine(line, actions, change, () => {
    rememberAsked(STAR_KEY);
    return true;
  });
}
