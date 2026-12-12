# 56. A theme toggle, and a CRT theme

Date: 2026-12-12 - Status: accepted

## Context

The site followed the system's light or dark setting, with no way to choose. Visitors asked for a
choice, and for something with more character than either: a nostalgic look, like the green phosphor
terminals scanned documents used to be read on.

## Decision

- **A toggle in the top bar** cycles Auto, Light, Dark and CRT (`apps/web/src/theme.ts`). Auto is the old
  behaviour and the default. The button names the theme it shows, and its accessible name also says
  which one a press moves to.
- **The choice is kept in `localStorage`** under `ui-theme` (brand-neutral, invariant 6), like the
  "re-read pages with text" choice; Auto removes the key. If storage is unavailable the choice lasts for
  the visit. Nothing about it is sent anywhere.
- **The root element's `data-theme` picks the tokens** in `tokens.css`. With none set, the light tokens
  and the `prefers-color-scheme: dark` block apply as before. Picking Dark on a light system needs the dark
  values outside the media query too, so they are written twice; the two blocks must be kept in step.
- **CRT is CSS only:** green phosphor ink (`#3dff6e` on `#030a04`), amber warnings, squarer corners, the
  system's monospace font (no font is downloaded), a text glow, scanlines and a darkened edge drawn by
  `body::after`, and a faint band rolling down the screen (`body::before`), removed under reduced motion.
  The overlays sit under the top layer, so dialogs, and the pages in the compare dialog, are not
  striped. The paper colours (`--paper`, `--find-mark`) stay as they are in every theme.
- **The tool's page only.** The toggle is in the shared top bar but `hidden` until `theme.ts` runs; the
  guides and the 404 page have no script (ADR 54), so they keep following the system.

## Considered

- **A `<select>` or menu:** clearer with many themes, but four fit a single button, and a menu needs
  its own keyboard and focus handling.
- **Applying the stored theme before the first paint:** would need an inline script, which the CSP
  (`script-src 'self'`) does not allow, or a second blocking script. The module script runs right after
  parsing, so a visitor who picked a theme can see the system's for a moment on load.

## Consequences

- A new colour token must be set in the CRT block too, or CRT shows the light value.
- Tests: `apps/web/test/theme.test.ts` (stored values, the cycle, the button's label).
