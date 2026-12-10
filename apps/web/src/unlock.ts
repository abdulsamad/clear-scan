// The password of a PDF that needs one to open (ADR 53), asked for in its card. main.ts keeps it on the
// card, in this tab's memory only, to open the file with: it is never stored or sent anywhere.

export interface Unlock {
  readonly element: HTMLFormElement;
  /** Opening the file with the password typed (Open is busy), or done trying. */
  busy(on: boolean): void;
  /** The password tried didn't open the file: it is marked, selected and focused, to type again. */
  wrong(): void;
  focus(): void;
}

let forms = 0;

/** A password form that calls `open` with what was typed. */
export function createUnlock(open: (password: string) => void): Unlock {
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

  show.addEventListener('click', () => {
    const shown = input.type === 'text';
    input.type = shown ? 'password' : 'text';
    show.textContent = shown ? 'Show' : 'Hide';
    show.setAttribute('aria-label', shown ? 'Show password' : 'Hide password');
  });
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  element.addEventListener('submit', (event) => {
    event.preventDefault();
    if (button.disabled || !input.value) return;
    open(input.value);
  });

  return {
    element,
    busy(on) {
      button.disabled = on;
      button.textContent = on ? 'Opening' : 'Open';
      input.readOnly = on;
    },
    wrong() {
      input.setAttribute('aria-invalid', 'true');
      input.focus({ preventScroll: true });
      input.select();
    },
    focus() {
      input.focus({ preventScroll: true });
    },
  };
}
