# 13. Anonymous usage counter

Date: 2026-11-28 - Status: accepted (amended 2026-12-24: four coarse fields added, see "How well it
went"; 2026-12-27: `from` added, see "Which of our sites linked here"; 2026-12-31: Cloudflare Web Analytics, rejected
below, now counts page views, see ADR 76)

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

Since 2026-12-24 it also carries the four fields of "How well it went" below, and since
2026-12-27, for some visits, `from` ("Which of our sites linked here").

Never sent: file names, contents, text, hashes, cookies, or any identifier. Nothing is stored on the
device for counting (a "first use" flag was considered and dropped: it would be device storage that
exists only for analytics, and the zone analytics already estimate visitors).

Not sent for the site's own sample (ADR 63), so the totals are of people's own files.

Not sent at all when the browser sends Global Privacy Control: one check, no UI. Do Not Track is not
checked: browsers have deprecated it and it was never binding.

There is no notice or opt-out switch on the page. The event holds no personal data, so there is
nothing a visitor needs to consent to or withdraw from; the README and this record disclose exactly
what is sent, and the code is public. (A first version had a footer line and a "Don't count me"
switch; they were removed to keep the page clean, which also means nothing is stored on the device.)

A Cloudflare Pages Function (`functions/api/event.ts`) accepts only same-origin `POST`s of at most 256
bytes whose JSON has exactly those four fields in range (since 2026-12-24, exactly one of the shapes
below), and writes them - and nothing about the request, not the IP or headers - to the Workers
Analytics Engine dataset `ocr_usage`, bound in `wrangler.toml`. Anything else gets 400/403/405/413 and is not stored. The same-origin check stops other
sites posting events; it does not stop someone scripting fake ones, so the totals are indicative.

## How well it went (2026-12-24)

The counter said how much was converted, not whether it came out well, nor whether the two ways the
page offers to get a better result are used: trying a few pages first (ADR 14) and "Convert again"
after a change of language. The maintainer approved four more fields on the same event. There is still
one event per job, no second event, nothing stored on the device, no identifier, and none of it under
Global Privacy Control.

| Field   | Value                                                                                              |
| ------- | -------------------------------------------------------------------------------------------------- |
| `again` | `1` if the file's card was made by the "Convert again" button, else `0`                            |
| `tried` | `1` if a try of some of the file's pages finished on that card before it was converted, else `0`   |
| `low`   | of the pages OCR found text on, the share that read below the low-confidence limit (60), as a step |
| `blank` | of the pages put through OCR, the share no text was found on, as a step                            |

A step is `0` none, `1` some but under 10%, `2` from 10% to under 50%, `3` half or more, or `4` nothing to
measure: the file had no pages to take that share of.
The share itself, the number of such pages and which pages they are never leave the device.

- **`low` and `blank` are sent only with `done`.** A failed or cancelled job has no result to measure,
  so its event has `again` and `tried` and no steps (not a step of 0, which would say "none").
- **Pages are told apart as the summary tells them** (`summarize`, `apps/web/src/summary.ts`;
  `pageShares` in `usage.ts` is the same rule, and a unit test holds the two together). Pages kept as
  they were and pages that couldn't be read (ADR 28) are in neither share.
- **Nothing to measure is not "none".** A file whose pages all kept their real text sends 4 for both, and
  one on which no text was found sends 4 for `low`. As 0 they would count as files that read perfectly.
- **Pages that couldn't be read are not reported.** A file with one good page and 99 such pages sends 0
  for both, like one that read well throughout. Saying so would take another field; read the totals as
  being about the pages OCR did read.
- **A page with marks nobody could read counts as a page without text.** ADR 57's `unreadInk` pages are
  among `blank`, with the pages that are blank to look at: the pipeline counts them among `emptyPages`
  and the summary gives them the kind `blank`, and "no text was found" is exactly what happened on
  both. The event does not tell the two apart. A fifth field for it was considered and left out: each
  field is one more thing sent, and a high `blank` step on files that read well otherwise already
  points at them.
- **`again` is the button, not the file.** The same file dropped a second time by hand sends 0: telling
  would take remembering the file, which the page doesn't. A card made by the button sends 1 whatever
  becomes of it.
- **`tried` is a try that finished.** One cancelled, failed or still running when the conversion
  started sends 0: its result was never seen. A try still sends no event of its own (ADR 14).

**Pages cached before this change send only the first four fields** - the service worker keeps a
page (ADR 46) - and are counted as before. The function accepts exactly these shapes and rejects any
other mix, any unknown field and any value out of range:

| Outcome               | Fields besides the first four    |
| --------------------- | -------------------------------- |
| any                   | none (an older page)             |
| `failed`, `cancelled` | `again`, `tried`                 |
| `done`                | `again`, `tried`, `low`, `blank` |

**Columns are only ever added at the end**; the first four stay where they were, so rows already
stored and queries already written keep their meaning.

| Column    | Holds                                                                                         |
| --------- | --------------------------------------------------------------------------------------------- |
| `blob1`   | `outcome` (also the index)                                                                    |
| `blob2`   | `from`; empty if not sent                                                                     |
| `double1` | `megabytes`                                                                                   |
| `double2` | `pages`                                                                                       |
| `double3` | `languages`                                                                                   |
| `double4` | `low` + 1: 1 none, 2 under 10%, 3 under 50%, 4 half or more, 5 nothing to measure; 0 not sent |
| `double5` | `blank` + 1, the same way                                                                     |
| `double6` | `again` + 1: 1 no, 2 yes; 0 not sent                                                          |
| `double7` | `tried` + 1: 1 no, 2 yes; 0 not sent                                                          |

The newer columns hold the value plus one because Analytics Engine gives 0 for a column a row doesn't
have: rows written before the change read 0 there, and so do events from older pages and the steps of
jobs that didn't finish. 0 therefore always means "not sent", never "none" or "no".

## Which of our sites linked here (2026-12-27)

PolyChat, another of our sites, links here when a file someone adds is a scan. To tell whether that
link is useful, the event of a job on a page opened from it also has `from: "polychat"`.

- The page reads it from the link's `utm_source` when the job ends and keeps it nowhere. Every other
  value, and every other `utm_` parameter, is ignored.
- It is sent only if it is on the fixed list `SOURCES` in `functions/api/event.ts`, and the function
  rejects anything else, so it cannot carry an ID or free text. Adding a site means adding it there, in
  the README and in this record, which the page's Questions link to.
- It may come with any outcome, beside `again` and `tried`; pages cached before those existed never
  send it. All other visits leave it out.
- It counts jobs, not visitors: someone who leaves without starting one is not in it.

For the jobs that came from PolyChat, add `AND blob2 = 'polychat'` to the queries below.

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

How finished files read, and how many of them followed a try or "Convert again" (rows that sent the
fields only). A step of 4 is nothing to measure: leave those rows out of any share of files that read well.
Pages that couldn't be read show in neither step (see above):

```bash
curl -s "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $TOKEN" --data "
    SELECT double4 - 1 AS low, double5 - 1 AS blank,
           SUM(_sample_interval) AS jobs,
           SUM(_sample_interval * (double6 - 1)) AS again,
           SUM(_sample_interval * (double7 - 1)) AS tried
    FROM ocr_usage
    WHERE timestamp > NOW() - INTERVAL '30' DAY AND blob1 = 'done' AND double4 > 0
    GROUP BY low, blank
    ORDER BY low, blank"
```

Analytics Engine keeps data for three months.

## Consequences

- Invariant 1 in ARCHITECTURE.md is narrowed from "nothing derived from a file" to "nothing that
  identifies a file or its contents; the only thing sent is this coarse event".
- The site now has a small server component (one Function, one binding). It runs only for `/api/event`;
  static files are served as before.
- The README states exactly what is counted; the page itself says nothing about it. (Since ADR 48 the
  page's Questions say it too, and since ADR 54 the guides point to it.)
- Since 2026-12-24 the event says a little about a file's pages: two rough steps. It is still
  nothing that identifies a file or its contents (invariant 1): a step is shared by every file whose
  pages read about as well, and no page, word or count is in it. The README, the page's Questions and
  the guides were changed in the same commit to say so.
- Since 2026-12-31 the page's Questions give a short summary in plain words and link here for the full
  list, which was too dense to read there. What is sent did not change.
