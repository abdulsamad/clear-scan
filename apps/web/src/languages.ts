// Language picker: a native <dialog> with search and checkboxes. The choice is remembered per browser.
import { allLanguages, DEFAULT_LANGUAGES, type LanguageInfo } from '@clearscan/core/langs';
import { closeAnimated, openModal } from './dialog';

/** A new choice fades in on the page: `--dur-enter`, as the dialog has just left. */
const FADE_MS = 400;
const STORAGE_KEY = 'ocr-languages';
/** Each extra language slows recognition, so keep the set small. */
export const MAX_LANGUAGES = 4;

const languages = allLanguages();
const byCode = new Map(languages.map((l) => [l.code, l]));
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

function loadSaved(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    if (Array.isArray(saved)) {
      const valid = saved.filter((c): c is string => typeof c === 'string' && byCode.has(c));
      if (valid.length) return valid.slice(0, MAX_LANGUAGES);
    }
  } catch {
    // storage blocked or corrupt: fall back to the default
  }
  return [...DEFAULT_LANGUAGES];
}

/**
 * The languages a link asks for, as `?lang=hin,eng` (a guide's button, ADR 54), or null if it names
 * none this site hosts. Hosted ones only: the others come from jsDelivr, and are downloaded only once the
 * visitor picks them, where the picker says so. For this visit only: they aren't saved unless the
 * visitor confirms them with Done, as any choice in the picker.
 */
export function linkedLanguages(search: string): string[] | null {
  const asked = new URLSearchParams(search).get('lang')?.split(',') ?? [];
  const valid = [...new Set(asked.filter((code) => byCode.get(code)?.bundled))].slice(0, MAX_LANGUAGES);
  return valid.length ? valid : null;
}

/** A link's languages, taken out of the address once read, so a reload has the visitor's own back. */
function takeLinkedLanguages(): string[] | null {
  if (typeof location === 'undefined') return null; // not in a browser (the unit tests)
  const url = new URL(location.href);
  if (!url.searchParams.has('lang')) return null;
  const linked = linkedLanguages(url.search);
  url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
  return linked;
}

let selected = takeLinkedLanguages() ?? loadSaved();

export const selectedLanguages = (): readonly string[] => selected;

/** A language's name as the picker shows it ("French" for `fra`). */
export const languageName = (code: string): string => byCode.get(code)?.name ?? code;

let openPicker: (() => void) | null = null;

/** Open the language dialog, as the "Change" button does (for the hint that a language may be wrong). */
export function openLanguagePicker(): void {
  openPicker?.();
}

/** `onChange` runs after the visitor picks a different set of languages. */
export function initLanguagePicker(onChange?: () => void): void {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const chosen = el('langs-chosen');
  const openButton = el<HTMLButtonElement>('langs-change');
  const dialog = el<HTMLDialogElement>('langs-dialog');
  const search = el<HTMLInputElement>('langs-search');
  search.placeholder = `Search ${languages.length} languages`;
  const list = el('langs-list');
  const note = el('langs-note');
  const limit = el('langs-limit');

  const item = (lang: LanguageInfo) => {
    const label = document.createElement('label');
    label.className = 'lang';
    label.dataset.search = `${lang.name} ${lang.code}`.toLowerCase();
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = lang.code;
    const name = document.createElement('span');
    name.textContent = lang.name;
    label.append(box, name);
    if (!lang.bundled) {
      const size = document.createElement('span');
      size.className = 'lang-size';
      size.textContent = mb(lang.bytes);
      label.append(size);
    }
    return label;
  };
  const group = (title: string, items: LanguageInfo[]) => {
    const section = document.createElement('section');
    section.className = 'lang-group';
    const heading = document.createElement('h3');
    heading.textContent = title;
    section.append(heading, ...items.map(item));
    return section;
  };
  list.append(
    group(
      'On this site',
      languages.filter((l) => l.bundled),
    ),
    group(
      'Downloaded on first use',
      languages.filter((l) => !l.bundled),
    ),
  );
  const boxes = [...list.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];

  const checkedCodes = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const sync = () => {
    const codes = checkedCodes();
    const full = codes.length >= MAX_LANGUAGES;
    for (const box of boxes) box.disabled = full && !box.checked;
    limit.hidden = !full;
    const downloads = codes
      .map((c) => byCode.get(c))
      .filter((l): l is LanguageInfo => Boolean(l && !l.bundled));
    note.hidden = downloads.length === 0;
    if (downloads.length) {
      const total = downloads.reduce((sum, l) => sum + l.bytes, 0);
      note.textContent =
        `${downloads.map((l) => l.name).join(', ')} (${mb(total)}) will be downloaded once from ` +
        'cdn.jsdelivr.net, a public file CDN, and checked against a known fingerprint. ' +
        'Your PDFs never leave this device.';
    }
  };
  const renderChosen = () => {
    chosen.textContent = selected.map(languageName).join(', ');
  };

  const open = () => {
    for (const box of boxes) box.checked = selected.includes(box.value);
    search.value = '';
    filter();
    sync();
    openModal(dialog);
  };
  openButton.addEventListener('click', open);
  openPicker = open;
  list.addEventListener('change', sync);

  const filter = () => {
    const query = search.value.trim().toLowerCase();
    for (const label of list.querySelectorAll<HTMLElement>('.lang')) {
      label.hidden = Boolean(query) && !label.dataset.search?.includes(query);
    }
    for (const section of list.querySelectorAll<HTMLElement>('.lang-group')) {
      section.hidden = !section.querySelector('.lang:not([hidden])');
    }
  };
  search.addEventListener('input', filter);
  // Enter in the search box ticks the first match instead of submitting the dialog.
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const first = list.querySelector<HTMLInputElement>('.lang:not([hidden]) input:not(:disabled)');
    if (first) {
      first.checked = !first.checked;
      sync();
    }
  });

  // Close with an exit transition; Esc goes through the same path.
  dialog.querySelector('form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const button = event.submitter;
    void closeAnimated(dialog, button instanceof HTMLButtonElement ? button.value : 'cancel');
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void closeAnimated(dialog, 'cancel');
  });

  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'done') return;
    const codes = checkedCodes();
    const before = selected.join();
    selected = codes.length ? codes : [...DEFAULT_LANGUAGES];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(selected));
    } catch {
      // not persisted; the choice still applies to this visit
    }
    renderChosen();
    if (selected.join() === before) return;
    chosen.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' });
    onChange?.();
  });

  renderChosen();
}
