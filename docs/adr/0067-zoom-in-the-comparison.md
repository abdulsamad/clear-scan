# 67. The comparison zooms, both sides as one

Date: 2026-12-31 - Status: accepted, steps glide since ADR 70, their spot and the arrow keys as in ADR 71 - Builds on ADR 36, 39, 42, 49 and 66

## Context

Side by side, a page is at most 571 pixels wide. An A4 page is then shown at 72% of its real size, with 10
point print under 10 pixels high: hard to read against a scan, and hard to select a word in. The browser's
own zoom makes the whole dialog larger and hardly helps, as the pages get no more of the window.

## Decision

- **Zoom from fitting (1) to 3 times that,** with buttons between "Show text" and the page buttons, which stop
  at 1, 1.5, 2 and 3. The middle one says the zoom and goes back to fitting. So do the keys `+`, `-` and `0`;
  with Ctrl or Cmd they stay the browser's. A pinch, on a touch screen or a trackpad, and Ctrl with the
  wheel go to any zoom between.
- **Both sides zoom and move as one.** There is one scroller for both, as before. Side by side its content is
  made wider by as much as a page outgrows its side; the pair of pages sticks in view, and each page is moved
  inside its own window by the scroller's position. Two scrollers kept in step would lag each other by a
  frame. On a phone (ADR 66) one page shows, so it simply scrolls, and switching sides keeps the spot.
- **The spot under the pointer or between the fingers stays there;** from the buttons and keys, the middle of
  what shows. The zoom stays from page to page, and each page starts at its top.
- **At once, with no animation,** from the buttons too: they are pressed repeatedly (ADR 39).
- **Scrolling moves the page, dragging still selects text.** The scroller can be focused, and zoomed in the
  left and right arrow keys then move over the page instead of turning it.
- **Drawn again for the zoom.** The fitted image is enlarged at once; when the zoom has rested for 150 ms the
  page is drawn at the size it shows at and takes its place once decoded. These images are large, so only the
  page shown has them. `renderPreview` draws no page larger than 4096 x 4096 pixels in area, which every
  WebKit canvas allows.
- **Finding a word (ADR 49) also scrolls sideways** when the match is outside the window.

## Considered and rejected

- **A magnifying glass over the pointer.** It covers the text to select, and a finger covers it in turn.
- **Scaling the pages with a CSS transform.** The text layer is already sized from its page's width, so a
  wider page needs nothing more, and scrolling and selecting work as they did.
- **A wider dialog.** It helps only on large screens, and there not enough.

## Consequences

- The footer has more in it: at 480 pixels or less, Previous and Next are arrows, named for screen readers.
- Under a wheel's or a pinch's many changes the pages are laid out again each time; the images are not drawn
  again until it rests. The text's scale is the zoom times the scale at which the page fits, worked out in
  CSS: set by script from each new width, the text was laid out twice. Median time of a step on the 1827
  sample, headless on the development Mac: 13 ms in WebKit (21 before), 9 in Firefox (14), 9 in Chromium.
- Beyond the scan's own resolution a zoom shows larger pixels, not more detail.
- Tests: `e2e/check-and-download.spec.ts`, `packages/core/test/render.test.ts`.
