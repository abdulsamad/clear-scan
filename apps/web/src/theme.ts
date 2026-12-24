// The colour theme (ADR 56, 58): the system's light or dark, or the other one for a visitor who picks it.
// The choice is kept in this browser only, like the other settings, and never sent anywhere.
// public/theme-boot.js applies a stored choice before the first paint; keep its key and names in step.

export const THEMES = ['auto', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** Brand-neutral storage key (invariant 6). */
export const THEME_KEY = 'ui-theme';

/** A stored value as a theme: anything unknown, or nothing, is `auto`. */
export function parseTheme(value: string | null | undefined): Theme {
  return (THEMES as readonly string[]).includes(value ?? '') ? (value as Theme) : 'auto';
}

/**
 * The theme after a press of the button: the opposite of what is on screen. Where that is what the
 * system asks for anyway it is `auto`, so a visitor who switches and switches back follows the system
 * again instead of being pinned to one theme (ADR 58).
 */
export function toggledTheme(theme: Theme, systemDark: boolean): Theme {
  const dark = theme === 'auto' ? systemDark : theme === 'dark';
  if (dark !== systemDark) return 'auto';
  return dark ? 'light' : 'dark';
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

/** The fade under way, if any: a second press replaces it, and only the last one clears up. */
let fade: ViewTransition | null = null;

/**
 * Runs `change` with the page crossfading from the old theme to the new as one picture. At once where
 * view transitions are missing or the visitor asked for less motion.
 */
function fadeTo(change: () => void): void {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('startViewTransition' in document)) return change();
  const root = document.documentElement;
  root.classList.add('theme-fading'); // what fades, and what doesn't (base.css)
  const transition = document.startViewTransition(change);
  fade = transition;
  transition.ready.catch(() => {}); // skipped (a second press, a hidden tab): the theme still changes
  void transition.finished.finally(() => {
    if (fade !== transition) return;
    fade = null;
    root.classList.remove('theme-fading');
    // Browsers find the hovered element again a moment after the fade, or when the pointer next moves.
    addEventListener('pointermove', () => root.classList.remove('theme-hovered'), { once: true });
  });
}

/** Applies the stored theme and wires the top bar's button, which is hidden until this runs. */
export function initThemeToggle(button: HTMLButtonElement): void {
  const system = matchMedia('(prefers-color-scheme: dark)');
  let theme = storedTheme();
  /** Names the button for what a press does. Its icon needs nothing: it follows the theme's tokens. */
  const label = (): void => {
    const dark = theme === 'auto' ? system.matches : theme === 'dark';
    button.ariaLabel = button.title = `Switch to ${dark ? 'light' : 'dark'} theme`;
  };
  applyTheme(theme);
  label();
  button.hidden = false;

  system.addEventListener('change', label);
  // While the page fades, Chromium and WebKit give a press on it to the root element. One where the button
  // is counts as pressing it, so a quick second press turns the theme around instead of being lost. Told
  // by the root as its target, not by a fade under way: a press can begin in one and end after it.
  document.addEventListener('click', ({ target, clientX: x, clientY: y }) => {
    if (target !== document.documentElement) return;
    const { left, right, top, bottom } = button.getBoundingClientRect();
    if (x >= left && x <= right && y >= top && y <= bottom) button.click();
  });
  // A held Enter presses a button over and over: the page would flash between light and dark.
  button.addEventListener('keydown', (event) => {
    if (event.repeat) event.preventDefault();
  });
  button.addEventListener('click', () => {
    // The root takes the hover too while the page fades: keep the button looking hovered (components.css).
    if (button.matches(':hover')) document.documentElement.classList.add('theme-hovered');
    const next = toggledTheme(theme, system.matches);
    theme = next;
    storeTheme(next);
    label();
    fadeTo(() => withoutTransitions(() => applyTheme(next)));
  });
}
