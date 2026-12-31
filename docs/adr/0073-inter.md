# 73. The site's text is in Inter, hosted here

Date: 2026-12-31 - Status: accepted

## Context

The site used each system's own font, so it looked different on a Mac, on Windows and on Android. The maintainer
wanted one look, in Inter, and first thought of Google Fonts' link for it.

## Decision

- **Inter for Latin text, from this site.** A link to Google Fonts would give every visitor's address to Google
  (the site's whole point is that nothing leaves the device), would need the CSP loosened for styles and fonts, and
  would not work offline, as the service worker leaves other origins alone (ADR 46). The font is the same.
- **Two files, each with every weight:** Latin (49 KB), preloaded by every page, and the further Latin letters of
  Polish, Turkish and others (83 KB), which a page fetches only if it uses one. They are Fontsource's copies of
  Google's subsets (`@fontsource-variable/inter` 6.0.2), kept in `apps/web/src/fonts/`: no dependency for two files.
  Vite gives them hashed names under `/assets/`, so they are cached for good and stored for offline use.
- **Other scripts stay in the system's font.** Inter has no Arabic, Hebrew, Indic or East Asian letters.
- **Text shows at once,** in Arial set to Inter's width and height, and changes to Inter when it arrives
  (`font-display: swap`). Where there is no Arial (Android), it is the system's font until then.

## Consequences

- A first visit downloads 49 KB more. The service worker then stores both files in the background.
- Inter is 8 to 15% wider than Apple's system font: a tight line has to be checked in it.
  The home page's headline is 48 pixels at most, not 52, to stay on two lines.
- To change a file, replace it and update `scripts/notices.ts`; its license is `public/licenses/inter.txt`.
- The brand images (`scripts/brand-assets.ts`) are still drawn in the system's font.
- Tests: `e2e/seo.spec.ts`.
