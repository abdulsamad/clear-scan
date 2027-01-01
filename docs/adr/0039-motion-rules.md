# 39. Motion rules for the web app

Date: 2026-12-03 - Status: accepted

## Context

The web app already moved with care: tokens for its curves and durations (`tokens.css`), cards that
cascade in, dialogs that fade and rise, a reduced-motion block. But the rules behind it lived only in
the code, so each change could quietly drift from them: hover effects that stick on touch screens,
text buttons with no response to a press, a removed card that vanished and let the list jump, a
full-screen sheet on phones that grew from the middle with its edges showing, a check that popped in
from 40% of its size. These are easy to undo by accident because each one looks like a detail.

The rules follow Emil Kowalski's writing on UI motion (emilkowal.ski/ui), which the tokens were
already taken from.

## Decision

- **Motion needs a purpose:** orientation (where something came from or went), feedback (a press
  registered) or continuity (a change of state that would otherwise jump). Nothing animates for
  decoration, and actions repeated from the keyboard do not animate: in the compare dialog they swap a
  page that was drawn before at once; only a page still being drawn fades in when it arrives. With a
  mouse or a finger the page left fades out over the next one (ADR 72).
- **Fast, and ease-out.** Most UI transitions are `--dur-fast` or `--dur-base` (under 250 ms) with
  `--ease-out`; a dialog, and a sheet that slides in from an edge, use `--ease-drawer` and
  `--dur-enter`. Exits are quicker than entrances. Nothing uses ease-in.
- **Only `transform` and `opacity` move**, plus colour changes, and the slight blur that cards and
  buttons already clear as they arrive (`enter`, `arrive`). Layout changes (a card leaving the list) go
  through a view transition, which moves snapshots, never by animating sizes.
- **Nothing grows from nothing:** entrances start from a scale of 0.9 or more with opacity 0. Modals
  keep a centred origin; a full-screen sheet on a phone rises from the bottom edge.
- **Interruptible things use transitions**, not keyframes (dialogs, presses, hovers). Keyframes are
  for one-off arrivals (cards, buttons, the check).
- **Every pressable responds:** buttons scale to 0.97 for `--dur-press`; the drop zone, a large
  surface, to 0.99; text buttons (`.link`) dim instead of moving. A pressed button is also shaded inside its
  edge, and a main button drops from its hover and its shadow closes up, so it goes down like a real one
  (2027-01-01).
- **One exception to "nothing for decoration"** (2027-01-01, the maintainer's wish): a band of light crosses a main
  button once when a pointer comes over it (`--sheen`). Not on leaving, on touch screens or under reduced motion.
  The headline's story is not one: it explains (ADR 77).
- **Small controls show what a press did** (2027-01-01): a checkbox gives and its check is drawn, a phone's switch
  stretches the way it will go, the arrow of Re-read goes round once as it is turned on, a new language fades in. The
  check is uncovered with `clip-path`, on 12 pixels: the one thing besides `transform` and `opacity` that moves.
- **Hover only on a real hovering pointer:** hover styles sit in
  `@media (hover: hover) and (pointer: fine)`, so a tap on a touch screen never leaves one stuck on.
- **Lists:** items arriving together cascade by `--stagger`; a card removed from the list fades out
  while the cards below glide up (a view transition scoped to the list, where element-scoped view
  transitions exist; elsewhere it is removed at once, as before).
- **Only what a press does something to answers a pointer.** A rim or a tint, and at most a pixel or two of
  movement; text and figures stay still, as moving they would look like buttons. A file's card shows its rim, to say
  which one is being worked on. Its edge and the upload panel's catch light near the pointer, in shades of the
  brand's blue, and nothing else does: on every card it was too much (`prism.ts` says where the pointer
  is; only opacity and colour are animated). On a light page the two also take a tint of that blue under the pointer
  (`--pane-tint`), and at rest only a thin rim, without which white glass can't be seen; a tint at rest looked heavy.
  A file's card has about half of all this (2027-01-01): a pointer is over it most of the time. A question
  in the Q&A has less again: a hint of the blue in its fill and rim, and a third of the light on its edge (not in the
  guides, which have no script to follow the pointer). The credit in the home page's footer has the light at full
  strength, though it is not pressed (the maintainer's wish).
- **Both dialogs have a gloss** (2026-12-31, the maintainer's wish): light from the top left, the brand's blue from the
  far corner, a bright line on the edge (`--gloss-*`), and from 641 pixels the page behind blurred through them.
  Not on a phone: a dialog covers nearly all of the page there, and a blur redone for each step of a pull is work.
  They are solid under `prefers-reduced-transparency` and `prefers-contrast: more`. The scanned pages have none of it.
- **Reduced motion keeps fades and drops movement.** Under `prefers-reduced-motion: reduce` nothing
  moves, scales or blurs; opacity and colour changes stay. View transitions are off entirely.
- **Durations, curves and colours come from `tokens.css` only** (AGENTS.md). A new value is a new
  token there.

## Consequences

- A UI change is checked against these rules as well as against light and dark mode, phone width,
  keyboard use and reduced motion (the UI row of AGENTS.md's change checklist).
- On touch-only and stylus devices there are no hover styles at all; press feedback (`:active`) is
  what they see.
- The list's view transition names the cards only while it runs (`ul.jobs[data-moving]`), so a
  card's own transition (finishing, failing) still captures the card as its root. If both run at
  once, which needs a file to finish within a quarter second of another being removed, one of them
  may show its end state without moving.
- Older motion still outside these rules (raw durations in the drop zone's absorb and the check's
  stroke, the progress bar's width transition, which native `<progress>` leaves no other way to
  animate) is left as is until it is next touched.
