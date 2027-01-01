# 81. English punctuation read in Arabic text becomes Arabic

Date: 2027-01-01 - Status: accepted

## Context

Tesseract often reads the Arabic comma as the English one. On the 12 `arabic` benchmark pages it wrote 159 English
commas and no Arabic one; the correct text has 397 Arabic commas and no English one. Its semicolons and
question marks were all Arabic there, but nothing says they always are. ADR 51 found that about 40% of the Arabic errors were commas.

## Decision

- **The rule** (`withArabicMarks`, `packages/core/src/engine/arabic.ts`): `,` `;` `?` right after an Arabic-script
  letter or vowel mark, with no digit after it, become U+060C, U+061B and U+061F. A word that looks like a web or e-mail
  address is left alone: it may hold Arabic letters before a `?`.
- **Languages:** when Arabic, Persian or Urdu is among those chosen. Urdu is in because it was measured to gain. Persian
  is not in the benchmark: it has the same marks. Other languages in Arabic script are left as read.
- **One rule, each output's own words.** Only the word around a mark decides, and one character replaces one, so the
  same function corrects the page's text, each word of Tesseract's PDF layer, and each word of its list (the doubtful
  ones). The layer is corrected in `visualOrder` before ADR 30 reorders a word, while it is still in reading order; its
  boxes stay the same.
- **All or none:** a layer that can't be rewritten (ADR 30) keeps its English marks, and then the text and the words do
  too, so that what is found in the PDF is what the text file says.
- **Pages with real text** are never corrected. Whether a page is one (ADR 29) is decided with Arabic and English
  punctuation taken as the same, so the correction can't turn a kept page into a read one.
- `PIPELINE_VERSION` is 15.

## Alternatives

- **Correcting only the `.txt`:** the PDF, which is the product, would not match it, in search or in the comparison.
- **Correcting the finished PDF:** its words are in visual order by then, and pages with real text are in it too.
- **Forbidding the English marks (`tessedit_char_blacklist`):** it would take them from numbers and English text too.

## Measured

Full categories, error rates before and after, the same on macOS and Linux. "PDF" is the text copied from the finished file.

| Category   | Pages | CER              | WER              | PDF CER          | PDF WER          |
| ---------- | ----- | ---------------- | ---------------- | ---------------- | ---------------- |
| `arabic`   | 12    | 2.60% -> 1.87%   | 12.75% -> 8.89%  | 2.61% -> 1.87%   | 12.78% -> 8.92%  |
| `urdu`     | 12    | 21.90% -> 21.83% | 63.47% -> 63.37% | 21.87% -> 21.80% | 63.44% -> 63.35% |
| `scan-200` | 40    | 0.04% -> 0.04%   | 0.30% -> 0.30%   | 0.04% -> 0.04%   | 0.31% -> 0.31%   |

No other category moved. No page of these three got worse in either measure, and the English text came out the same to
the character. Of the 159 English commas in Arabic, 158 were replaced (one follows a full stop), and 14 of 15 in Urdu.
The text and the PDF had the same marks on every page.

## Consequences

- Commas Tesseract reads as something else (`.`, `:`, the letter hamza), or not at all, stay wrong: the output has 158
  for the 397 in the correct text.
- An English mark that really is printed after an Arabic letter comes out as the Arabic one.
- A mark after a closing quote or bracket stays as read: no letter comes right before it. One of the 447 marks in the
  correct Arabic text is in such a place.
- Tesseract's text can join words its layer keeps apart, in languages written without spaces. With such a language and
  Arabic chosen together, a mark beside such a join could differ between the two. Not seen in a real reading.
- A page on the edge of ADR 29's limit, whose own text has Arabic marks, may now be kept where it was read before: the
  marks no longer count as a difference.
- Tests: `packages/core/test/arabic.test.ts` (the rule), `layer.test.ts` (text, finished PDF and doubtful words agree, in
  the right order), `classify.test.ts` (kept pages), `e2e/ocr.spec.ts` (an Arabic page).
