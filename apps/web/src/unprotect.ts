// Under a card's buttons, for a PDF that opened with its password: the same PDF without that password
// before converting, and the searchable PDF without it after (ADR 82). main.ts does the work.

import { downloadIcon } from './download';

/** What came of it: what to say on the card, and whether that is an error. */
export interface Unprotected {
  text: string;
  error?: boolean;
  /** Nothing more to do here: only `text` stays. */
  finished?: boolean;
}

export interface UnprotectOptions {
  /** The file's name on its card, for screen readers: several cards can offer this at once. */
  name: string;
  /** What it does and what it means, read before the button. */
  note: string;
  label: string;
  /** The button downloads the file: it has the downloads' icon. */
  downloads: boolean;
  run: () => Promise<Unprotected>;
}

export interface Unprotect {
  readonly element: HTMLElement;
  /** The card moves on: the offer goes, or, while it works, stays only to say how that went. */
  retire(): void;
}

const WORKING = 'Removing the password';
/** Work shorter than this (ms) isn't announced: it would only flash by. */
const SAY_AFTER = 400;

let offers = 0;

export function createUnprotect({ name, note, label, downloads, run }: UnprotectOptions): Unprotect {
  const template = document.getElementById('unprotect-tpl');
  if (!(template instanceof HTMLTemplateElement))
    throw new Error('#unprotect-tpl is missing from index.html');
  const element = template.content.firstElementChild?.cloneNode(true) as HTMLElement;
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const button = q<HTMLButtonElement>('.unprotect-go');
  const about = q<HTMLElement>('.unprotect-note');
  const said = q<HTMLElement>('.unprotect-said');
  element.setAttribute('aria-label', `Password of ${name}`);
  about.textContent = note;
  about.id = `unprotect-${++offers}`;
  button.setAttribute('aria-describedby', about.id); // what it means is heard with the button
  button.append(...(downloads ? [downloadIcon()] : []), label);

  let working = false;
  let retired = false;
  const say = (text: string, error = false) => {
    said.textContent = text;
    said.classList.toggle('error', error);
  };
  /** Only what it says is left. */
  const reduce = () => {
    about.remove();
    button.remove();
  };
  button.addEventListener('click', () => {
    if (working) return;
    working = true;
    // Not `disabled`, which would drop keyboard focus. The label stays, so nothing beside it moves.
    button.setAttribute('aria-disabled', 'true');
    say('');
    const timer = setTimeout(() => say(WORKING), SAY_AFTER);
    void run().then(({ text, error, finished }) => {
      clearTimeout(timer);
      working = false;
      button.removeAttribute('aria-disabled');
      say(text, error);
      if (finished) reduce();
      // After the card moved on only an error is still worth its place.
      if (retired && !error) element.remove();
    });
  });
  return {
    element,
    retire() {
      if (!working) return element.remove();
      retired = true;
      reduce();
      say(WORKING);
    },
  };
}
