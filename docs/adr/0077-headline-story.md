# 77. The headline shows what the tool does

Date: 2027-01-01 - Status: accepted

## Context

The headline marks "searchable" as selected text (ADR 60), the state a scan is in afterwards. Nothing on the first
screen showed the change itself: a scan coming in dirty and going out as text. The maintainer asked for a small
animation of that, repeating, ending on the headline as it is. ADR 39 says nothing moves for decoration, and ADR 60
turned down a caret that blinks for ever.

## Decision

- **The headline tells it, in just under 5 seconds:** its letters are stamped crooked and smudged one by one, a few further
  out of place, like a bad scan; a light passes and each letter snaps straight; the marked word is selected. The
  headline is shown plain for 2 seconds first.
- **It explains, so it is allowed** where the caret was not: it is the product's one idea, in the place that names it.
- **The headline itself is never changed.** Copies are laid over it, letter by letter where the browser set them, and it
  is hidden meanwhile. At the end they are removed, so what is at rest is the headline as written.
- **It is told twice, 7 seconds apart, and then the headline stays still** until the page is loaded again. Once is
  easily missed; more, even after a long break, pulls at the eye while people read or choose a file.
- **It ends at the first file,** the sample's too, and is not told again on that page.
- **People who have converted a file of their own see it once per page load** in that browser: they know what the site
  does, so it is a greeting. `ocr-used` in `localStorage` says so: how many they converted (ADR 78).
  It holds nothing about the files and is never sent.
  The sample does not set it.
- It plays only on the tool's page with the headline on screen, and never under `prefers-reduced-motion` or in forced
  colours. Where it will not play, its code is not even loaded.
- **Only `transform` and `opacity` move.** The smudge is a blurred copy that fades, not an animated blur. The selection
  is a clipping box sliding one way and its content the other, which redraws nothing.
- **The words are in the page once.** The copies are CSS content with empty alternative text, so search engines, screen
  readers, find and copy see one headline. The code is loaded when the page is idle; without it the headline stands.

## Considered

- **Only the marked word, as a small slip of paper being cleaned:** built first, and too small to notice.
- **The whole page as a dirty scan, or a file cleaned over the upload panel:** they hide what people came to use.
- **A search that finds the word; a pointer that copies it; letters falling, or bursting apart:** tried as sketches.
  The maintainer chose crooked and stamped letters, with a little of the scatter.

## Consequences

- WCAG 2.2.2 asks for a way to pause movement that starts by itself and goes on for over five seconds. Each telling is
  shorter and there are two at most, but there is no button to pause it, so this is not a strict pass.
- The headline is hard to read for about 3 seconds of each telling.
- `headline.css` repeats the look of `h1 mark` from `base.css`. Change them together.
