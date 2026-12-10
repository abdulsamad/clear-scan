// The password of a PDF that needs one to open (ADR 53), asked for in its card. main.ts keeps it on the
// card, in this tab's memory only, to open the file with: it is never stored or sent anywhere.

export interface Unlock {
  readonly element: HTMLFormElement;
  /** Opening the file with the password typed (Open is busy), or done trying. */
  busy(on: boolean): void;
  /**
   * The password tried didn't open the file: the line under the field says so, and what was typed is
   * selected to type again. `typed` puts that password back in a new form (one asked for again later).
   * The field takes focus only if focus was in this form or nowhere, never from wherever else it is.
   */
  wrong(typed?: string): void;
  focus(): void;
}

const WRONG = "That password doesn't open this PDF. Check it and try again.";

let forms = 0;

/** A password form for the file `name` that calls `open` with what was typed. */
export function createUnlock(name: string, open: (password: string) => void): Unlock {
  const template = document.getElementById('unlock-tpl');
  if (!(template instanceof HTMLTemplateElement)) throw new Error('#unlock-tpl is missing from index.html');
  const element = template.content.firstElementChild?.cloneNode(true) as HTMLFormElement;
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const label = q<HTMLLabelElement>('.unlock-label');
  const input = q<HTMLInputElement>('.unlock-input');
  const show = q<HTMLButtonElement>('.unlock-show');
  const hint = q<HTMLElement>('.unlock-hint');
  const button = q<HTMLButtonElement>('.unlock-open');

  const id = `unlock-${++forms}`;
  input.id = `${id}-input`;
  label.htmlFor = input.id;
  hint.id = `${id}-hint`;
  input.setAttribute('aria-describedby', hint.id);
  // Several cards can ask at once: each field and button says which file it is for.
  q<HTMLElement>('.unlock-label .visually-hidden').textContent = ` for ${name}`;
  q<HTMLElement>('.unlock-open .visually-hidden').textContent = ` ${name}`;
  const privacy = hint.textContent ?? '';

  let busy = false;
  const clearWrong = () => {
    if (!input.hasAttribute('aria-invalid')) return;
    input.removeAttribute('aria-invalid');
    hint.classList.remove('error');
    hint.textContent = privacy;
  };

  // A click on Show leaves focus and the caret in the field, so typing goes on; Tab still reaches it.
  show.addEventListener('pointerdown', (event) => event.preventDefault());
  show.addEventListener('click', () => {
    const shown = input.type === 'text';
    input.type = shown ? 'password' : 'text';
    show.textContent = shown ? 'Show' : 'Hide';
    show.setAttribute('aria-label', shown ? 'Show password' : 'Hide password');
  });
  input.addEventListener('input', clearWrong);
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    if (!input.value) return input.focus();
    open(input.value);
  });

  return {
    element,
    busy(on) {
      busy = on;
      // Not disabled: that would drop keyboard focus (as Try pages, review.ts). The label stays "Open",
      // so the row doesn't change width; the card's status says "Opening PDF".
      if (on) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
      input.readOnly = on;
    },
    wrong(typed) {
      if (typed !== undefined) input.value = typed;
      input.setAttribute('aria-invalid', 'true');
      hint.classList.add('error');
      hint.textContent = WRONG;
      const at = document.activeElement;
      if (at && at !== document.body && !element.contains(at)) return;
      input.focus({ preventScroll: true });
      input.select();
    },
    focus() {
      input.focus({ preventScroll: true });
    },
  };
}
