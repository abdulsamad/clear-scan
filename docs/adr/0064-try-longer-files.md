# 64. Trying pages first is for longer files

Date: 2026-12-30 - Status: accepted (narrows ADR 14 and 36)

## Context

Every file waited with a box for the pages to try (ADR 36), even a file of one page. On a short file that
is a question with no use: the box was filled in with three pages, so on a three-page file a try did the
same work as converting it, and the visitor then had to convert it as well.

## Decision

- **From six pages** (`TRY_FROM` in `apps/web/src/main.ts`) a file offers the pages to try, as before. A
  file of five or fewer shows only "Convert all 5 pages" and Remove, and no "Try pages" button.
- **It is still opened when added,** so its page count, a password it needs and a file that can't be read
  are still told before converting. Its copies are let go of at once.
- **A file whose length isn't known yet keeps the button.** Of several files added together only the first
  is opened (ADR 14). Pressing "Try pages" on another opens its pages to try whatever its length: a button
  that vanished when pressed would look broken. Once closed, a short one no longer offers it.
- **The sample has six pages** (ADR 63), so it shows trying pages too.

## Consequences

- With the wrong language chosen, a short file shows it after converting, not before. The finished card
  says so and offers "Convert again" (ADR 47), and its pages open beside the original (ADR 44).
- Tests: `e2e/preview.spec.ts` (five pages, six pages, several files) and `e2e/usage.spec.ts` (the sample).
