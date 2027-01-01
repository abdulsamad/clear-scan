# 61. The tool has the first screen to itself

Date: 2026-12-30 - Status: accepted

## Context

On a desktop the headline, drop zone and facts took about 630px, so the Questions (ADR 48) showed on the
first screen of most laptops and every monitor. The page looked short, and reading matter competed with
the one thing to do there. Portrait tablets had the same.

## Decision

- **The headline, drop zone and facts are one section, `.first-screen`,** at least as tall as the window
  under the top bar: `100svh` less `--bar`. The questions come after it, so they start below the first
  screen at any window size. Where the tool needs more height, as on most phones, it takes it.
- **`svh`, not `vh` or `dvh`:** the section fits with a phone's address bar showing, and doesn't change
  height as the bar slides away.
- **The drop zone keeps a wide shape,** 3:2 beside the headline and 2:1 in one column, and spare height goes
  around the parts. On wide screens the facts sit near the bottom of the first screen, centred as a group.
  Keeping them right under the drop zone was tried, and the maintainer preferred this. Stretching the zone to
  fill the height was tried first: beside the headline it came out square, and looked too big.
- **With a file added, or unfinished work from earlier (ADR 47), the section is only as tall as what is
  in it,** so those sit right under the drop zone and not a window further down. The layout changes in one
  step and `firstscreen.ts` glides the parts to their new places with transforms alone. CSS by itself
  could only animate the height, which lays the page out again on every frame. No glide under reduced
  motion.
- **A file can be dropped anywhere on the page,** not only on the drop zone: while one is dragged over it
  the whole window becomes the drop zone and covers the page, so there aren't two to choose from. Not while a dialog is open, as the file would land behind it, and not
  for something dragged from the page itself, such as a page's picture.
- **The drop zone's words say so once:** "Drop PDFs or images anywhere, or click here to choose." They said
  "here, or anywhere on this page", two answers to one question. On a touch screen, where nobody drags a
  file, they are "Choose PDFs or images. Tap here to start." CSS picks (`hover` and `pointer`), so only the
  words shown are read out.
- **On a phone the zone is a button** (2026-12-31). A dashed box says "drop here", which nobody does there, and "Try
  a sample" under it was a filled bar, so it looked like the main thing to do. Now "Choose PDFs or images" is the one
  filled button, without "Tap here to start", and the sample is a plain line. With a file added the zone is the
  small "Add more files" row, as before. The language and "Re-read pages" are a group of rows as in a phone's
  settings: the whole language row opens the list, and re-reading is a switch.
- **A phone's first screen shows that button whole** (2027-01-01). With the browser's bars showing, an iPhone SE leaves
  about 550px, and the button started below them. So a phone gets a shorter line under the headline, without "Drop
  in", and no upload icon over the button.

## Consequences

- `--bar` in `base.css` is the top bar's height, also used for `scroll-padding-top` and the Questions
  heading. It is the one length to change with the bar (this replaces ADR 60's note on that).
- Code that scrolls to something on the page while it may be gliding must use where it is laid out
  (`pageTop` in `main.ts`), not `getBoundingClientRect` or `scrollIntoView`, which count the transform.
- `e2e/seo.spec.ts` checks six window sizes.
- The questions are still in the page's HTML, in the same order, for search engines.
