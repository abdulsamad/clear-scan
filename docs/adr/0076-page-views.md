# 76. Page views, counted by Cloudflare Web Analytics

Date: 2026-12-31 - Status: accepted (replaces ADR 13's rejection of Cloudflare Web Analytics; the usage event itself is
unchanged)

## Context

The usage event (ADR 13) counts jobs, not visits: it can't say how many people open the site and never add a file, which
guides are read, or where visitors come from. The zone's traffic statistics count requests, bots among them.

Cloudflare Web Analytics had been switched on for the Pages project. Cloudflare added its script to every page, and the
CSP blocked it, so it counted nothing and left an error in every visitor's console. The maintainer chose to let it run,
knowing that it is outside code on the page where people open private files.

## Decision

- **Our own loader** (`apps/web/public/outside.js`), on the home page and the guides, adds the script. Cloudflare's
  automatic setup stays off for this site: it ignores Global Privacy Control and always adds the newest script.
- **Nothing depends on the loader.** It is outside the bundle and the service worker's list, under a name blockers don't
  look for. In the bundle, the main script came to import its file, and blocking that file stopped the whole tool.
- **One pinned script.** Its address names a version, the CSP allows that address alone, and `integrity` makes the
  browser refuse a file with another hash. Version 2026.10.1 was read before it was pinned.
- **Reports go to one address,** `https://cloudflareinsights.com/cdn-cgi/rum`, the only one added to `connect-src`.
- **Nothing under Global Privacy Control:** the script isn't even fetched.
- **Only at the site's own address** (`siteUrl` in `brand.json`), so previews, forks and tests are not counted.
- **Not on the 404 page,** whose address can be anything a visitor typed.

## What it sends

Read from the script, and from the reports of a real visit. One report when the page has loaded, one the first time it is hidden or left:

- when the page was opened, its address, and the address of the page that linked to it, both without their query;
- the browser's engine and version, and the system's version;
- how the page was opened (a link, a reload, the back button), over which protocol, its size, and the memory its script
  uses;
- how long the page took to load, how steady it was and how fast it answered, with the element behind each figure: its
  tag, id and classes (`#try-sample`), its size and place, and the address of an image (for a picture made in the page,
  a random `blob:` address that opens nothing elsewhere) and how it was requested;
- whether the slowest response was to a pointer or a key;
- a random number for this page load, which is stored nowhere, so it can't link two visits.

It reads no cookie and stores nothing on the device. It sends no file, file name or text. As with any request, Cloudflare
sees the visitor's IP address, as it already does as the site's host, and shows the visitor's country.

**Keep file names out of ids and classes:** they are the one part of the page's content the script reads.

## Considered

- **A page view event of our own,** sent to `/api/event`: no outside script and no change to the CSP, but no load times
  and no dashboard.
- **Allowing `beacon.min.js` without a version:** never needs updating, but Cloudflare could change what runs here
  without anyone reading it.
- **Hosting the script here:** the same protection as the hash, with someone else's code to license and keep.

## Consequences

- The CSP is wider by one script and one address. The hash limits the script to the file that was read; the address
  accepts reports, and nothing in the site sends it anything else.
- If Cloudflare withdraws the pinned version, counting stops and the tool goes on working. A new version means reading it,
  then changing `outside.js` and `_headers` together (a unit test checks that they match).
- Ad blockers stop the script, so the figures are a minimum.
- The automatic setup must stay off for this site: in the Pages project, and by a Configuration Rule on the zone ("Disable
  Real User Monitoring" for this hostname), as the zone's other sites use it. The CSP blocks any
  version but the pinned one, but an automatic script of that same version would run under Global Privacy Control too.
- Page views and jobs can be compared as totals only: nothing links the two.
- The README, the page's Questions and the guides say so.
- Tests: `apps/web/vite/outside.test.ts`, `e2e/pageviews.spec.ts`.
