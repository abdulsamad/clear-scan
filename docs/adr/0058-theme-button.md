# 58. A sun and moon button instead of the theme picker

Date: 2026-12-24 - Status: accepted. Replaces the picker and the instant switch of ADR 56.

## Context

ADR 56's picker was a native `<select>` under a glass pill. It worked everywhere, but it opened the
system's plain list, took two presses for what is nearly always "the other one", and gave a rarely used
setting as much room in the top bar as the GitHub button. The maintainer asked for an icon that
animates.

## Decision

- **One button, two states.** A press switches to the opposite of what is on screen. When that is what
  the system asks for anyway, the stored choice is removed (`toggledTheme` in `theme.ts`), so switching
  and switching back returns the visitor to following the system. Auto stays the default and always
  reachable without being a third state to explain. A stored choice the system later comes to match is
  kept, so a system that changes by time of day doesn't undo it.
- **The button's name says what a press does** ("Switch to dark theme"), and follows the system's changes.
- **The sun turns into the moon** in one drawing: the disc grows, the rays turn and draw in, and a bite
  slides over it. The shapes follow `--dark`, a 0 or 1 set beside the colours in `tokens.css`, so the icon
  is right from the first paint, needs no state of its own, and turns around mid-way on a second press.
- **The page crossfades** as one picture, with a view transition of the document (`theme-fading`), instead
  of flipping between dark and light at once. The controls' own transitions are still off while it changes
  (ADR 56), and the icon is captured apart so its movement is seen live.
- **A held key counts once.** Holding Enter repeats a button's press, which would flash the whole page
  between light and dark many times a second (WCAG 2.3.1 allows three).
- **Reduced motion, or no view transitions:** the theme changes at once, as before.

## Considered

- **Cycling Auto, Light, Dark** with one button: still rejected, as in ADR 56. It applies a theme on the
  way to the one wanted, and one of its three steps never changes anything visible.
- **Animating the colour tokens** (`@property` and a transition on the root): restyles every glass surface on
  each frame on the main thread, which is busy while a file converts. The crossfade is two pictures.

## Consequences

- Light on a light system can no longer be pinned against a later change of the system: it is Auto.
- During the fade, browsers disagree on which element gets a press: Firefox gives it to the button only if
  the button itself isn't captured apart, Chromium and WebKit give it to the root element. So the icon is
  captured, not the button, and `initThemeToggle` also takes a press that landed on the root element where the button is.
  The hover goes the same way, so `theme-hovered` keeps the button's look and the pointer's cursor.
  `e2e/theme.spec.ts` checks quick presses; run it in all three engines after changing this.
- The cards' `view-transition-name`s are off during the fade, so a card fades with the page.
- `--dark` must be set in both dark blocks of `tokens.css`, like every dark value (ADR 56).
