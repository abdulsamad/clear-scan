// The colour theme (ADR 56): follow the system's light or dark, or pick one.
// The choice is kept in this browser only, like the other settings, and never sent anywhere.
// public/theme-boot.js applies a stored choice before the first paint; keep its key and names in step.

export const THEMES = ['auto', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** Brand-neutral storage key (invariant 6). */
export const THEME_KEY = 'ui-theme';

/** A stored or picked value as a theme: anything unknown, or nothing, is `auto`. */
export function parseTheme(value: string | null | undefined): Theme {
  return (THEMES as readonly string[]).includes(value ?? '') ? (value as Theme) : 'auto';
}

/**
 * The stored theme. A value no longer offered (a theme tried and dropped, ADR 56) is removed, so the
 * visitor is back on Auto for good rather than on every load.
 */
function storedTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    const theme = parseTheme(stored);
    if (stored !== null && theme === 'auto') localStorage.removeItem(THEME_KEY);
    return theme;
  } catch {
    return 'auto'; // storage unavailable
  }
}

function storeTheme(theme: Theme): void {
  try {
    if (theme === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    // not persisted; still applies to this visit
  }
}

/**
 * Sets `data-theme` on the root element (none for `auto`, so tokens.css follows the system) and
 * points the browser's `theme-color` at the theme's background.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'auto') delete root.dataset.theme;
  else root.dataset.theme = theme;

  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.dataset.auto ??= meta.content;
    meta.content =
      theme === 'auto'
        ? meta.dataset.auto
        : getComputedStyle(root).getPropertyValue('--bg').trim() || meta.content;
  }
}

/**
 * Runs `change` with every transition off, so a new theme lands at once instead of each button and
 * card fading its colours on its own schedule (the way next-themes' `disableTransitionOnChange` does).
 * Reading a computed style makes the browser apply the new colours while the transitions are off.
 */
function withoutTransitions(change: () => void): void {
  const root = document.documentElement;
  root.classList.add('theme-switching');
  change();
  void getComputedStyle(root).color;
  requestAnimationFrame(() => root.classList.remove('theme-switching'));
}

/** Applies the stored theme and wires the top bar's picker, which is hidden until this runs. */
export function initThemePicker(select: HTMLSelectElement): void {
  const picker = select.closest<HTMLElement>('.theme-picker');
  const show = (theme: Theme): void => {
    select.value = theme;
    if (picker) picker.dataset.current = theme;
  };
  const theme = storedTheme();
  applyTheme(theme);
  show(theme);
  if (picker) picker.hidden = false;

  select.addEventListener('change', () => {
    const picked = parseTheme(select.value);
    storeTheme(picked);
    withoutTransitions(() => applyTheme(picked));
    show(picked);
  });
}
