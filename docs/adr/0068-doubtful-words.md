# 68. The comparison marks the words the OCR was unsure of

Date: 2026-12-31 - Status: accepted - Builds on ADR 36, 39, 49, 65, 66 and 67

## Context

The summary says which pages read with low confidence, but not where on them. To check a page, someone had to
read all of it against the scan, and the page itself doesn't show what was read: its text is invisible.

Tesseract says how sure it is of each word, in the tab-separated output it is already asked for (ADR 65).
Whether that tells mistakes from right words was measured on 125 pages of the benchmark corpus (the quick set,
and all 45 pages of the three categories of real scans), each word read aligned with the known text:

| Words below | Real scans: wrong | Real scans: of the wrong ones | All: wrong | All: of the wrong ones |
| ----------- | ----------------- | ----------------------------- | ---------- | ---------------------- |
| 60          | 75%               | 47%                           | 72%        | 44%                    |
| 70          | 72%               | 56%                           | 67%        | 53%                    |
| **80**      | **68%**           | **67%**                       | **62%**    | **64%**                |
| 90          | 60%               | 82%                           | 52%        | 80%                    |

"Wrong" is the share of the marked words that were misread, "of the wrong ones" the share of all misread words
that are marked.

## Decision

- **A word Tesseract trusts less than 80 is doubtful** (`DOUBTFUL_BELOW`, `doubtful.ts` in core). Two of three
  marked words are then mistakes on real scans, and two of three mistakes are marked. `PageResult` has these
  words: their text, confidence and box. Only these: a long file has hundreds of thousands of words.
- **Marked by where they are on the page, not in the text layer.** The box is worked out from the image
  Tesseract read, its tilt and its quarter turn undone. The layer's words come in another order (right to left,
  ADR 30), and matching text would fail on the words that matter most, the garbled ones.
- **Off until asked for,** with a checkbox beside "Show text". A poor page has a hundred marks, in the way of
  someone who only wants to see the result. How many there are shows with the marks: beside an unticked box it
  was a number that nobody could place (ADR 72).
- **A dotted red line under each, on the searchable side only,** as a spelling checker does. The original stays
  clean to compare with.
- **Two buttons step through them, over all the pages the comparison has,** and say "3 of 12".
  The word looked at has a ring on both sides and, on the searchable one, a label with what was read. On a
  phone that side is shown. The word is brought into view, at whatever zoom, at once (ADR 39), and read out.
  Turning the page leaves it; the buttons then go on from the page shown.
- **They are called doubtful, not wrong.** A third of them are right.

## Considered and rejected

- **A threshold of 60, as for pages (`LOW_CONFIDENCE`).** It misses over half of the mistakes.
- **A threshold of 90.** It finds more, but on good scans nearly every mark is on a word that is right: 5 to 22
  a page.
- **Marks on both sides.** A poor page has a hundred: then neither side is easy to read.
- **Correcting a word there.** Useful, but it means editing the text layer: a decision of its own.

## Consequences

- A third of the misread words are not marked: a page without marks is not a page without mistakes.
- On clean scans in Latin script there are few marks, 1 to 8 a page, and most of those words are right.
- Urdu, Arabic and Chinese get many marks a page (221, 67 and 141 measured). For Urdu that is fair: 59% of its
  words were misread.
- Opened with "Check 3 pages", the comparison has only those pages, so the buttons stay on them.
- `PIPELINE_VERSION` is 13: pages saved by an unfinished job of an earlier version are read again.
- What is read is unchanged: no reading was added, and no setting of Tesseract's.
- Tests: `packages/core/test/doubtful.test.ts`, `e2e/check-and-download.spec.ts`.
