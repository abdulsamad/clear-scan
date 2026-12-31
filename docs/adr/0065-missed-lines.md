# 65. A page with missed lines is read again as one block, and a 1 is never read as "|"

Date: 2026-12-31 - Status: accepted, second reading changed by ADR 69 - Builds on ADR 10, 52 and 57

## Context

An 11-page scan of a printed register (about 7 pt, 205-222 dpi, a private file) showed two faults no
benchmark category had:

- **Lines dropped without a word.** The left of one page is smeared: doubled sideways, as a sheet that
  moves under the scanner leaves it. Tesseract's layout analysis (PSM 3) lost whole lines there, though it
  can read them: 15.9% character errors, 3.5% read as one block of text (PSM 6). The page's mean confidence
  was 87, against 91-93 for the others, so nothing pointed at it.
- **"Class 1" read as "Class |"**, on 17 of about 44 such lines. In small thin print a 1 is a plain stroke.

One block can't be the rule: it reads straight across columns (ADR 10; 72-76% errors on `two-column`).

## Decision

In `recognize` (`packages/core/src/engine/tesseract.ts`):

- **A line that came out empty starts the check.** Tesseract's tab-separated output lists such lines as
  words of spaces. Most pages have none and pay only for that output.
- **Then what was missed is counted.** `marksOfWriting` (ADR 57) counts the marks the size of writing whose
  middle lies in none of the words read, nor within 0.4 of a word's height of one: Tesseract's boxes leave
  out parts of Chinese characters and the dots of Nastaliq. The boxes are in the copy Tesseract
  straightened, so the page's points are turned by the same angle first.
- **The page is read again as one block** when at least 25 marks, and at least 5% of the page's, were missed.
  For that reading only: the page segmentation mode is put back after it, also when it fails.
- **That reading is kept only if** it leaves at most half of those marks unread, has at least 0.8 of the
  first reading's words in the same order (longest common subsequence), and Tesseract trusts it at 50 or
  more and at most 5 points less than the first. The order protects columns. The confidence protects pages
  with pictures, from which one block reads junk words.
- **If the second reading fails**, the first is kept and the worker replaced before the next page, as after
  a failed page (ADR 28).
- **"|" is never an answer** (`tessedit_char_blacklist`), in any language.
- **Two benchmark categories**, corpus v1.5, additive as the earlier ones: `register` (12 pages of made-up
  entries in 7 pt at 220 dpi, every second one smeared) and `register-columns` (the same in two columns).
  Every name, address, code and logo is invented; e-mails use the domains reserved for examples and phone
  numbers those reserved for fiction. Set in Liberation Serif (SIL OFL).
- `PIPELINE_VERSION` is 12.

## Measured

On one Linux arm64 server with 2 cores, the pinned Chromium and SIMD core, `main` and this change in turn.

| Pages                         | Errors before | Now    |
| ----------------------------- | ------------- | ------ |
| `register` (12)               | 7.13%         | 4.16%  |
| `register-columns` (12)       | 11.83%        | 11.83% |
| The register scan's page 5    | 15.9%         | 3.5%   |
| The register scan: "Class \|" | 17 lines      | none   |

- **How much is missed:** 109 of 1,097 marks on the scan's smeared page, 35 at most on its other ten; 0-3 a
  page on four pages each of Chinese, Urdu, Arabic and Hindi. Two typed letters with handwriting on them
  miss enough to be read again; the second readings leave nearly as much and are not kept. One would have
  gone from 1.95% to 24.84% errors.
- **Words in order:** 0.88 or more where the block was right, 0.39-0.65 where it ran columns together.
- **Confidence:** the block reading was trusted 4 points less at most on the smeared pages (one point more on
  the scan's). On a drawn text page with a grainy picture in it, it covered the picture with about a hundred
  junk words, every word of the text in order, and was trusted 16 points less (13 on a smeared one); on the
  letter above, 18.
- **Ruled tables,** six drawn ones of 24 rows with rules 1-4 pixels wide: as many words right with "|" allowed
  as without. The two rules read as "|" came out as a backslash and a brace instead.
- **Time a page**, two runs each: `clean` 7% more, `chinese` 9%, `urdu` 0%, `letters` 16%, the register scan
  9%. Single runs of the same code differed by up to 15%. `register-columns` took 56% longer: its smeared
  pages are read twice, in vain.
- **The 23 categories there were before**, full set on CI, against `main`: none worse, `typescripts` 7.93%
  to 7.90%, `letters` 6.57% to 6.54%. The new ones there: `register` 4.15%, `register-columns` 11.82%
  (native Tesseract 6.34% and 3.91%). They raise the figure for all pages from 0.65% (525) to 1.12% (549).

## Tried and rejected

- **Enlarging the cleaned page** 1.35, 1.5 and 2 times (Catmull-Rom). The smeared page improved less than
  with one block, up to 70% slower, and "Class |" got no better.
- **Other ink settings** (Sauvola's k 0.2, Otsu) and reading the page uncleaned: neither fault fixed.
- **PSM 4** (one column of varying sizes): the same lines lost.
- **Characters read per mark** as the sign of missed lines: 2.46 on the smeared page, 2.09-2.45 on the rest.
- **Painting the words over and counting again.** On uneven paper the patches' edges count as marks: 450-680
  on `photo` pages that read without an error. Counted by position they have 0-2.
- **A margin of 2 pixels around words.** Chinese pages missed 62-93 marks and Urdu 27-63, so they were read
  twice: 39% and 59% more time.
- **Taking the empty lines for words.** They cover what was dropped, so nothing seems missed.
- **Counting only words Tesseract trusts** (30, 50 or 70) as reading a mark. Right words over smeared print
  score low too: at 30 it would have refused the block on every smeared `register` page.

## Consequences

- A page with a line that came out empty has its marks counted, on the main thread; one with enough missed
  takes one more recognition, whether or not it helps.
- A page in columns that loses lines stays as it was, and nothing says so. `register-columns` measures it.
- Dropped lines that Tesseract does not list as empty go unnoticed.
- A page mostly in one column with a part in several could still have that part run together, if it is under
  a fifth of its words. A few junk words from a small picture can come with lines found.
- A real "|" (a table drawn in text, code, some page footers) comes out as another character or not at all.
- The two categories were drawn to fail as the scan does; they are synthetic, and one register is all the
  real evidence there is. "Class |" does not show up on them, so the benchmark does not cover it.
- Tests: `packages/core/test/missed-lines.test.ts`.
