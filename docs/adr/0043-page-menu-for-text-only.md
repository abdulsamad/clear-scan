# 43. A right-click on a compared page opens a menu only for selected text

Date: 2026-12-03 - Status: accepted

## Context

Right-clicking a page in the comparison (ADR 36, 42) opened the browser's own menu. On a bare page,
its items are about the web page around it: Back, Reload, Save as, Print, Inspect. None of them
concerns the page being compared, and they made the comparison feel like a web page rather than a
document. With text selected, though, the menu is how many visitors copy it or look it up.

## Decision

- **No menu on a bare page.** A right-click with the mouse on either page, with no text selected
  before it, opens nothing (`review.ts`: `contextmenu` cancelled on the two page boxes).
- **The browser's menu for selected text.** With text already selected, a right-click opens the
  browser's menu as usual, so Copy and Look Up work.
- **No stray selection.** Safari selects the word under the pointer as the menu opens; when the menu
  is cancelled that selection is cleared too, so a right-click leaves nothing behind.
- **Touch is left alone.** A long press is how text is selected on a touch screen, so only a
  right-click that starts with the mouse is handled.

## Consequences

- The keyboard's menu key and Firefox's Shift+right-click still open the browser's menu: both are
  deliberate requests for it.
- "Save image as" was already out of reach, as the text layer covers each page (ADR 42).
- Removing the handler brings the menu back unnoticed in use; the comparison's e2e test checks both
  cases, including Safari's word selection.
