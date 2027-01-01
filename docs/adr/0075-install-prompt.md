# 75. Offering the installed app, once, after a good result

Date: 2026-12-31 - Status: accepted

## Context

The site has been installable since ADR 46: a manifest, icons and a service worker. Nothing on the page said so, and
on a phone, where finding a site again is hardest, few look in the browser's menu. Chrome on Android shows a bar of
its own at a moment it chooses, usually before the visitor has seen what the tool does.

Asking is easy to overdo. A question on arrival, a popup or a reminder would cost more goodwill than it earns.

## Decision

- **One line on the finished card, under its buttons**, on phones and tablets (`pointer: coarse`): "Scan often? Keep
  ClearScan on your home screen." with "Add" and "Not now". Not a popup.
- **After the first download of the visitor's own file that read well.** Never the sample, never without the browser's
  offer (`beforeinstallprompt`), never in the installed app, not for a file with no text, and not on a card with a page worth checking: low on
  confidence, not read, or without text though not blank. A ZIP or a folder save counts, if every file in it read well;
  the line is on the first of their cards.
- **Nothing moves when it shows.** Its room opens with the tap on the download, which is above it, and the line fades in
  there 1.5 seconds later. A ZIP or folder save that ends over half a second after its tap offers nothing, as opening the
  room then would move the cards below.
- **Asked once.** That it was asked is kept on the device (`install-asked`) from when the line shows, so ignoring it is
  an answer too. Cancelling the browser's dialog is a no. Without storage it is asked once a visit.
- **"Install app" in the footer,** at the end of the guides, while the browser can install, on any device, so a no can be taken back.
- **Chrome's own bar is held back on phones and tablets only.** A desktop keeps the icon in its address bar.
- **Three phone screenshots in the manifest**, for Android's larger install dialog. Only the sample appears in them.
  `pnpm readme:screenshots phone` makes them. Chrome drops, without a word, one that isn't 320 to 3840 pixels a side, is
  over 2.3 times as long as wide, or has another shape than the first; `test/manifest.test.ts` checks this.
- **Installs are not counted.** The usage event (ADR 13) is unchanged.

## Considered

- **Making room only when the line shows:** the figures and chart below would move just as a thumb reaches for them.
- **Remembering only a no:** the line would come back on every visit of someone who ignores it.
- **Instructions for iPhones:** Safari has no way to ask, and steps to follow are not one quiet line.

## Consequences

- Chromium only. Elsewhere no event comes, and neither the line nor the link ever shows.
- `prompt()` works once per event and needs a tap. After a no Chromium sends a new event, which keeps the link usable.
- The browser downloads the screenshots (about 350 KB) when it checks whether the site can be installed. They are not
  stored for offline use (ADR 46).
- They show the product's name and design: take them again after a change to either (`docs/RENAMING.md`).
- Tests: `apps/web/test/install.test.ts` and `e2e/install.spec.ts`, which stands in for Chrome's event and dialog. The
  real dialog needs a check by hand on an Android phone.
