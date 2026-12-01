# 27. Page trees whose /Parent links loop are read as pdf.js reads them

Date: 2026-12-01 - Status: accepted (replaces the refusal of /Parent loops in ADR 20)

## Context

A page takes its size, crop, rotation and resources from its ancestors when it has none of its own,
found by climbing `/Parent` links. When those links loop, pdf.js stops at the first node it would pass
a second time, and draws the file. pdf-lib climbs recursively and never stops, so reading such a page's
size (or copying the page into a sample) overflows the stack. ADR 20 therefore refused these files
with "This PDF's list of pages is damaged ...", although every viewer built on pdf.js opens them.

Cutting a loop is not enough on its own. Pages can join the loop at different nodes, and pdf.js climbs
each page's chain from where it joins: with `root -> middle -> root`, a page under root reads root then
middle, a page under middle reads middle then root. Once the loop is cut anywhere, one of them would
lose a value pdf.js gives it.

## Decision

`pageList` climbs every page's chain as it is in the file first (typing untyped ancestors in memory as
before). Then, for each page whose chain loops (`cutLoops` in `packages/core/src/pages.ts`):

- every inheritable entry the page lacks (`/Resources`, `/MediaBox`, `/CropBox`, `/Rotate`) is set on the
  page itself, to the value pdf.js reads for it (the entry as written: a reference stays a reference);
- then the node whose `/Parent` closed the page's loop loses that `/Parent`.

pdf-lib's climb then ends, and pdf.js, pdf-lib and any other viewer read the same values for every
page, whatever they would have done with the loop. This is saved: unlike the rest of ADR 20, the output's
tree is repaired, because a tree pdf-lib can't climb can't be given text at all. Chains that don't loop
are untouched. A `/Parent` that is not a dictionary, and a null `/Parent` on a `/Pages` node, are still
refused.

## Consequences

- Files with `/Parent` loops convert, and their output no longer loops. Pages on a loop carry their
  inherited entries themselves, also pages kept as is; they draw as before.
- pdf.js merges `/Resources` dictionaries found along the chain where pdf-lib takes only the first one.
  A page on a loop gets the first one, and the merge pdf.js did over nodes past the cut is lost. This
  would only matter for a page whose resources are split across ancestors on a loop.
- Tests: `packages/core/test/pages.test.ts` (a loop's pages read, sampled and saved with pdf.js's values).
