# 56. A light and dark theme picker

Date: 2026-12-12 - Status: accepted; the picker itself and the instant switch are replaced by ADR 58.
How the theme is stored, applied before the first paint and mapped to tokens still holds.

## Context

The site followed the system's light or dark setting, with no way to choose. Visitors asked for a
choice: someone on a light system may still want the dark look, or the other way round.

## Decision

- **A picker in the top bar** offers Auto, Light and Dark (`apps/web/src/theme.ts`). It is a native
  `<select>` named "Theme", laid transparent over a glass button that shows the current theme's icon
  (half circle, sun, moon) and name. One choice is one pick, and the platform's own list brings
  keyboard, screen reader and touch handling for free. The names share one grid cell, so the button
  keeps the width of the longest; on touch screens it is 44px tall. Auto is the old behaviour and the
  default.
- **The choice is kept in `localStorage`** under `ui-theme` (brand-neutral, invariant 6), like the
  "re-read pages with text" choice; Auto removes the key. A stored value that is not a theme on offer
  is treated as Auto and removed. If storage is unavailable the choice lasts for the visit. Nothing
  about it is sent anywhere.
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
- **The tool's page and the guides** (the guides since 2027-01-01; before, they followed the system, so someone who had
  picked dark got a light page on the next click). They load the boot script, and the button's own code after it
  (`src/guide.ts`), so the theme can be changed back where it is seen. The 404 page has no script and still follows
  the system: there the button is `hidden`.

## Considered

- **A retro CRT theme** (green phosphor text, scanlines, a power-on sweep), shipped briefly as a fourth
  choice in this ADR's first version (PR 53). Dropped by the maintainer's decision; the picker keeps to
  plain light and dark. A stored `crt` is now an unknown value: it shows Auto and is cleared.
- **One button cycling the themes:** hides what the choices are, and applies each one on the way to
  the one wanted. Replaced by the picker after a design review.
- **A custom menu:** looks closer to the rest of the glass UI, but needs its own keyboard, focus and
  dismissal handling; the native select needs none.
- **Applying the stored theme from the module script:** it runs after parsing, so a visitor who picked
  a theme saw the system's for a moment on every load.
- **Only the boot script on the guides:** the theme would be right, with no button there to change it back.

## Consequences

- A new colour token in the dark `prefers-color-scheme` block must be added to the `data-theme='dark'`
  block too, or Dark on a light system shows the light value.
- Renaming the storage key or a theme means changing `theme.ts` and `public/theme-boot.js` together.
- Tests: `apps/web/test/theme.test.ts` (stored values; the boot script for every theme, unknown values
  such as `crt` and unavailable storage) and the precache list in `apps/web/test/sw-rules.test.ts`.
