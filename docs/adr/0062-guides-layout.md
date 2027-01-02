# 62. The guides look like the tool's page

Date: 2026-12-30 - Status: accepted - Builds on ADR 54, 60 and 61

## Context

The home page got a new opening and used the full width of a desktop (ADR 60, 61). The guides (ADR 54)
shared its backdrop and top bar, but were still one narrow column of text under a bar twice as wide.
Someone who arrives on a guide from a search sees that first.

## Decision

- **The same opening as the tool's page:** the badge, a headline with one word marked, and a panel
  beside it, with the facts under both. The badge and the facts are shared parts
  (`partials/eyebrow.html`, `partials/facts.html`), so the pages can't say different things.
  `/remove-password-from-pdf/` has its own facts (since 2027-01-02): nothing is read there, so speed and
  languages don't matter.
- **The panel is an example of what the guide is about:** a word found on a page, text copied before and
  after, Hindi and English together, a file with a password. It is HTML and CSS, with no image, no script
  and nothing to press, and is hidden from screen readers: the text beside it says the same.
- **Not a whole screen tall,** unlike the tool's page. People come to a guide to read, so the first
  section may show.
- **On wide screens each heading stays beside its text,** as the Questions already do on the home page.
- **"Your device", not "your computer",** where the guides say files stay there, as the home page does.
- **The 404 page** sits in the middle of the window.

## Consequences

- The titles, descriptions, headline words, sections, links and measured figures are the same, and in the
  same order. The guides still have no script.
- The examples are made up. They show what the tool does and claim no accuracy.
- `e2e/guides.spec.ts` checks the layout from a phone to a desktop.
