# 70. A zoom step in the comparison glides

Date: 2026-12-31 - Status: accepted - Changes one point of ADR 67, by the rules of ADR 39

## Context

ADR 67 had the comparison's zoom change at once, from buttons and keys too, because they are pressed
repeatedly. In use the jump loses the reader's place: at the next size every word is somewhere else, and the
one being looked at has to be found again. Orientation is a purpose ADR 39 allows motion for.

## Decision

- **A step glides:** a zoom button, the keys `+`, `-` and `0`, and a notch of a mouse wheel with Ctrl. It takes
  `--dur-base` with `--ease-out`. The keys are an exception to ADR 39's rule for keyboard actions: the same
  step must not look like two different things.
- **A pinch does not:** it follows the fingers, on a touch screen or a trackpad, as before. Browsers
  report both a trackpad's pinch and Ctrl with a wheel as wheel events: one of 30 pixels or more is taken for a
  mouse's notch, unless a smaller one came in the 200 ms before, as in a quick pinch. A slow notch on a Mac is
  small too: it changes the zoom by little, at once.
- **Only a transform moves.** The pages have their new size and scroll position from the start, and each
  is drawn from where it showed. Laying the text out for every frame would cost 9 to 13 ms of each (ADR 67).
- **Another step on the way goes on from what shows.** Anything that measures the pages (a pinch, finding a
  word, stepping to a doubtful one) ends the glide first.
- **The sharp drawing (ADR 67) waits for the glide to end:** it takes the time of several frames.
- **Reduced motion:** the steps show at once.

## Consequences

- The scrolled stage, never shorter than what shows of it, clips the pages: one on its way to a smaller size
  could otherwise bring a scrollbar back where scrollbars take room, and with it resize both pages.
- A page's window clips it sideways only (`overflow: clip visible`): a page on its way to a smaller size is
  still taller than the window.
- Measured in Chromium on an M1 with its graphics card, on a real typescript: 60 frames a second, both pages in
  step, and the spot in the middle still within 0.1% of the page. In WebKit without one it also glides. Headless
  Firefox draws too few frames without one to tell.
- Tests: `e2e/check-and-download.spec.ts`.
