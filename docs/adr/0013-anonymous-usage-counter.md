# 13. Anonymous usage counter

Date: 2026-11-28 - Status: accepted, `from` added 2026-12-27

## Context

The maintainer wants a rough idea of use - how many jobs run and how much data is processed - without
learning anything about any file or person, and without a third party. Visitor counts already come free
from the Cloudflare zone's HTTP traffic analytics for `clearscan.abdulsamad.dev` (server logs; no script,
no cookie). Those cannot see jobs, which happen entirely in the browser.

Third-party analytics (including Cloudflare Web Analytics, which loads a script from
`cloudflareinsights.com`) were rejected: they add an outside script and a new domain to the CSP of a
privacy tool.

## Decision

When a job ends, the page sends one event with `navigator.sendBeacon` to the site's own `/api/event`
(`apps/web/src/usage.ts`):

| Field       | Value                                     |
| ----------- | ----------------------------------------- |
| `outcome`   | `done`, `failed` or `cancelled`           |
| `megabytes` | file size rounded to the nearest MB, 1+   |
| `pages`     | page count rounded up to a multiple of 10 |
| `languages` | how many OCR languages were used (1-4)    |
| `from`      | `polychat`, or left out                   |

`from` says that a link on one of our own sites opened the page, so we can tell whether that link is
useful. The page reads it from the link's `utm_source` when the job ends and keeps it nowhere. It is
sent only if it is on the fixed list `SOURCES` in `functions/api/event.ts`, and the function rejects
any other value, so it cannot carry an ID or free text. Adding a site means adding it to that list and
to the README and the home page's answer. Every other `utm_` value is ignored.

Never sent: file names, contents, text, hashes, cookies, or any identifier. Nothing is stored on the
device for counting (a "first use" flag was considered and dropped: it would be device storage that
exists only for analytics, and the zone analytics already estimate visitors).

Not sent at all when the browser sends Global Privacy Control: one check, no UI. Do Not Track is not
checked: browsers have deprecated it and it was never binding.

There is no notice or opt-out switch on the page. The event holds no personal data, so there is
nothing a visitor needs to consent to or withdraw from; the README and this record disclose exactly
what is sent, and the code is public. (A first version had a footer line and a "Don't count me"
switch; they were removed to keep the page clean, which also means nothing is stored on the device.)

A Cloudflare Pages Function (`functions/api/event.ts`) accepts only same-origin `POST`s of at most 256
bytes whose JSON has exactly those fields in range (`from` may be missing), and writes them - and nothing
about the request, not the IP or headers - to the Workers Analytics Engine dataset `ocr_usage`, bound in
`wrangler.toml`. Anything else gets 400/403/405/413 and is not stored. The same-origin check stops other
sites posting events; it does not stop someone scripting fake ones, so the totals are indicative.

## Reading the totals

Analytics Engine samples at high volume, so sums are weighted by `_sample_interval`. With an API token
that has Account Analytics Read:

```bash
curl -s "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $TOKEN" --data "
    SELECT blob1 AS outcome,
           SUM(_sample_interval) AS jobs,
           SUM(_sample_interval * double1) AS megabytes,
           SUM(_sample_interval * double2) AS pages
    FROM ocr_usage
    WHERE timestamp > NOW() - INTERVAL '30' DAY
    GROUP BY outcome"
```

`blob2` is `from`, empty for every other visit and for events from before 2026-12-27. For the jobs that
came from PolyChat, add `AND blob2 = 'polychat'` to the `WHERE`. Visitors who leave without starting a
job are not in these totals.

Analytics Engine keeps data for three months.

## Consequences

- Invariant 1 in ARCHITECTURE.md is narrowed from "nothing derived from a file" to "nothing that
  identifies a file or its contents; the only thing sent is this coarse event".
- The site now has a small server component (one Function, one binding). It runs only for `/api/event`;
  static files are served as before.
- The README states exactly what is counted; the page itself says nothing about it.
