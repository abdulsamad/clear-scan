// On a card whose PDF opened with its password: the same PDF without that password, or a searchable PDF
// without one (ADR 82). Shown only once the password has opened the file (unlock.ts asks for it).

const WARNING = 'Without a password, anyone who has the file can open it.';
const SIGNED = "This PDF is digitally signed: a new copy won't have a valid signature.";

export interface UnprotectOptions {
  /** The file's name on its card, for screen readers: several cards can offer this at once. */
  name: string;
  /** It holds a digital signature, which a new copy breaks. */
  signed: boolean;
  /** Whether the searchable PDF is to be saved without the password. */
  onChoice: (remove: boolean) => void;
  /** Save the file as it is, without its password; resolves with what to say once that is done. */
  save: () => Promise<string>;
}

export function createUnprotect({ name, signed, onChoice, save }: UnprotectOptions): HTMLElement {
  const template = document.getElementById('unprotect-tpl');
  if (!(template instanceof HTMLTemplateElement))
    throw new Error('#unprotect-tpl is missing from index.html');
  const element = template.content.firstElementChild?.cloneNode(true) as HTMLElement;
  const q = <T extends Element>(selector: string) => element.querySelector(selector) as T;
  const choice = q<HTMLInputElement>('.unprotect-choice');
  const button = q<HTMLButtonElement>('.unprotect-save');
  const label = q<HTMLElement>('.unprotect-label');
  const said = q<HTMLElement>('.unprotect-said');
  element.setAttribute('aria-label', `Password of ${name}`);
  q<HTMLElement>('.unprotect-note').textContent = signed ? `${WARNING} ${SIGNED}` : WARNING;
  choice.addEventListener('change', () => onChoice(choice.checked));

  const ready = label.textContent;
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true'); // not `disabled`, which would drop keyboard focus
    label.textContent = 'Removing the password';
    said.textContent = '';
    void save()
      .then((text) => (said.textContent = text))
      .finally(() => {
        button.removeAttribute('aria-disabled');
        label.textContent = ready;
      });
  });
  return element;
}
