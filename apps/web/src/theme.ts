// The colour theme (ADR 56): follow the system's light or dark, pick one, or the retro CRT look.
// The choice is kept in this browser only, like the other settings, and never sent anywhere.

export const THEMES = ['auto', 'light', 'dark', 'crt'] as const;
export type Theme = (typeof THEMES)[number];

/** Brand-neutral storage key (invariant 6). */
export const THEME_KEY = 'ui-theme';

export const THEME_NAMES: Record<Theme, string> = {
  auto: 'Auto',
  light: 'Light',
  dark: 'Dark',
  crt: 'CRT',
};

/** A stored value as a theme: anything unknown, or nothing, is `auto`. */
export function parseTheme(value: string | null | undefined): Theme {
  return (THEMES as readonly string[]).includes(value ?? '') ? (value as Theme) : 'auto';
}

/** The theme a press of the toggle moves to: the next in `THEMES`, wrapping around. */
export function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;
}

/** What the toggle says to a screen reader: the theme now, and what pressing it does. */
export function themeButtonLabel(theme: Theme): string {
  return `Theme: ${THEME_NAMES[theme]}. Switch to ${THEME_NAMES[nextTheme(theme)]}`;
}

function storedTheme(): Theme {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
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

/** Applies the stored theme and wires the top bar's toggle, which is hidden until this runs. */
export function initThemeToggle(button: HTMLButtonElement): void {
  const label = button.querySelector<HTMLElement>('.theme-name');
  let theme = storedTheme();
  const show = (): void => {
    applyTheme(theme);
    button.dataset.theme = theme;
    button.setAttribute('aria-label', themeButtonLabel(theme));
    button.title = themeButtonLabel(theme);
    if (label) label.textContent = THEME_NAMES[theme];
  };
  show();
  button.hidden = false;
  button.addEventListener('click', () => {
    theme = nextTheme(theme);
    storeTheme(theme);
    show();
  });
}
