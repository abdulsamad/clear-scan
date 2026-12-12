# 56. A theme picker, and a CRT theme

Date: 2026-12-12 - Status: accepted

## Context

The site followed the system's light or dark setting, with no way to choose. Visitors asked for a
choice, and for something with more character than either: a nostalgic look, like the green phosphor
terminals scanned documents used to be read on.

## Decision

- **A picker in the top bar** offers Auto, Light, Dark and CRT (`apps/web/src/theme.ts`). It is a
  native `<select>` named "Theme", laid transparent over a glass button that shows the current theme's
  icon (half circle, sun, moon, monitor) and name. One choice is one pick, and the platform's own list
  brings keyboard, screen reader and touch handling for free. The names share one grid cell, so the
  button keeps the width of the longest; on touch screens it is 44px tall. Auto is the old behaviour
  and the default.
- **The choice is kept in `localStorage`** under `ui-theme` (brand-neutral, invariant 6), like the
  "re-read pages with text" choice; Auto removes the key. If storage is unavailable the choice lasts for
  the visit. Nothing about it is sent anywhere.
- **Applied before the first paint** by `public/theme-boot.js`, a few lines loaded as a plain blocking
  script at the top of the tool page's `<head>`. An inline script would be simpler but the CSP
  (`script-src 'self'`) does not allow one, and loosening it is not worth this. The script is
  precached with the shell (`vite/precache.ts`), so it is there offline too. Its key and theme names
  must stay in step with `theme.ts`; a unit test runs it against each theme.
- **The root element's `data-theme` picks the tokens** in `tokens.css`. With none set, the light tokens
  and the `prefers-color-scheme: dark` block apply as before. Picking Dark on a light system needs the dark
  values outside the media query too, so they are written twice; the two blocks must be kept in step.
- **Switching is instant.** While a new theme is applied every transition is off for a frame
  (`.theme-switching`), so controls don't each fade to the new colours on their own schedule.
- **CRT is CSS only:** green phosphor ink (`#3dff6e` on `#030a04`), amber warnings, squarer corners, the
  system's monospace font (no font is downloaded), a faint single-layer text glow, and scanlines and a
  darkened edge drawn by `body::after`, light enough that text near the edges stays readable. Links are
  the brighter green and underlined, and form controls take the green accent. The overlays sit under
  the top layer, so dialogs are not striped, and the glow is limited to the top bar, the page and the
  footer: dialogs, and the words over a page in the compare dialog, have none. The paper colours
  (`--paper`, `--find-mark`) stay as they are in every theme.
- **Motion:** none that loops. Picking CRT runs one 600ms ease-out sweep down the screen (`.crt-power`,
  `body::before`), a power-on; a page load with CRT stored shows it at once, and reduced motion turns the
  sweep off.
- **The tool's page only.** The picker is in the shared top bar but `hidden` until `theme.ts` runs; the
  guides and the 404 page have no script (ADR 54), so they keep following the system.

## Considered

- **One button cycling the four themes** (this ADR's first version): reaching CRT took up to three
  presses through themes the visitor didn't want, each applied on the way, and the button hid what the
  choices were. Replaced by the picker after a design review.
- **A custom menu:** looks closer to the rest of the glass UI, but needs its own keyboard, focus and
  dismissal handling; the native select needs none.
- **Applying the stored theme from the module script** (the first version): it runs after parsing, so a
  visitor who picked a theme saw the system's for a moment on every load.
- **A rolling band down the screen, forever** (the first version): motion with no purpose that pulls
  the eye from the work, and costs a composited layer for as long as the page is open.
- **The theme on the guides too:** would need the boot script there, against ADR 54's no-script pages,
  with no picker on them to change it back.

## Consequences

- A new colour token must be set in the CRT block too, or CRT shows the light value.
- Renaming the storage key or a theme means changing `theme.ts` and `public/theme-boot.js` together.
- Tests: `apps/web/test/theme.test.ts` (stored values; the boot script for every theme, unknown values
  and unavailable storage) and the precache list in `apps/web/test/sw-rules.test.ts`.
