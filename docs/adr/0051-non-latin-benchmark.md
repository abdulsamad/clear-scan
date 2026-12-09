# 51. Hindi, Urdu, Arabic and Chinese are in the benchmark

Date: 2026-12-09 - Status: accepted

## Context

The app reads 123 languages, but the benchmark measured five, all in Latin script. Other scripts
"work but aren't measured": nothing said how well, and a change that hurt them (ADR 30 and 40 were
both about Arabic) passed the gate unseen. Hindi, Urdu, Arabic and Chinese are among the most used
languages the site hosts, and Urdu in Nastaliq, the style most printed Urdu uses, was expected to read
badly: better known before it is advertised.

## Decision

- **Four synthetic categories**, `hindi`, `urdu`, `arabic` and `chinese`, added to corpus v1 as French and
  the others were (v1.2, additive: earlier categories and their files are unchanged). Each has 12 pages,
  scanned at 200 dpi with light noise and JPEG, like the other languages, and is read with its own model.
  Real scans in these scripts are left for later.
- **Text**: public-domain prose from proofread Wikisource transcriptions: Premchand's _Sevasadan_ (1919),
  Nazir Ahmad's _Fasana-e-Mubtala_ (1885), al-Manfaluti's _an-Nazarat_ (1910s) and Lu Xun's _Call to
  Arms_ (1923), converted to Simplified Chinese by MediaWiki's own converter. 200 paragraphs each, in
  order from the start of the work, at least 120 characters long (60 for Chinese), without page numbers,
  headers, notes, licence boxes or zero-width characters. Each file's `sources` lists the pages and
  revisions it came from. The truth is the text as set, so the transcriptions' own typos don't matter.
- **Typesetting** (`SETTINGS` in `apps/web/bench/generate.ts`), pages alternating two typefaces as in
  Latin: Noto Serif / Sans Devanagari; Noto Nastaliq Urdu on every Urdu page; Noto Naskh Arabic / Noto
  Sans Arabic; Noto Serif / Sans SC. Sizes are each script's usual body size in print: 12 pt Devanagari,
  14 pt Arabic and Nastaliq, 10.5 pt Chinese (_wuhao_). Lines are 1.6, 1.8, 2.2 and 1.5 em apart, about
  each font's own line spacing, so marks above and below a line never touch the next. Arabic and Urdu are
  set right to left and aligned right. Chinese lines break between any two characters, but never before
  closing punctuation or after opening punctuation. Latin categories are set exactly as before.
- **Fonts**: the variable fonts are cut to their Regular instance with fontTools; the two Chinese fonts are
  also cut down to the characters their text uses (43 MB to 1.2 MB). The seven new fonts are 3.1 MB.
- **No system fonts**: a character missing from a bench font would be drawn in whatever font the machine
  has, and the corpus would depend on the machine that made it. `generate.bench.ts` lays out each
  category's whole text in each of its typefaces and asks Chrome which fonts drew it (DevTools protocol,
  `CSS.getPlatformFontsForNode`); generation fails if any system font did. Checked by adding a character
  the Chinese subset lacks: PingFang SC drew it, and generation stopped. Chrome reports fonts only for
  text it has laid out, so the check forces layout and waits a frame first; without that it saw nothing
  and passed.
- **Old text layer**: a random Latin letter for every character, spaces kept, as an English-only OCR
  leaves on a page in another script. Stripping it is tested as for Latin pages.
- **Scoring**: two normalisation rules, applied to both sides. Arabic-script vowel marks (U+064B-0652,
  superscript alef U+0670) and the tatweel are removed: writing leaves them out at will, and nobody types
  them to search. Hamza and madda above (U+0653-0655) stay, as letters such as ئ need them. Whitespace
  next to a Chinese or Japanese character is removed: those scripts don't space words, so a line break
  or a space between two characters is not a reading error. Chinese has no word error rate: its category
  is `unspaced`, `wer` is `null`, shown as "-", and left out of the overall WER. Neither rule touches
  Latin text: the quick set's 13 earlier categories score exactly as their baseline, in every field.
- **Copy-paste text of right-to-left pages** (`textLayer` in `apps/web/bench/run.ts`): pdf.js, which
  extracts the text, lists the words of a right-to-left line from left to right, as it does for any
  right-to-left PDF (ADR 30). Taken as it comes, Arabic copy-paste scored 69.6% against 4.1% for the
  OCR: a measure of pdf.js, not of the layer. Two more pdf.js habits showed up on these pages: it gives
  each word of a sloping line a line of its own (Tesseract reads some paragraphs on a slope of a few
  tenths of a degree, and ADR 30 places each word on it), and it puts a vowel mark that starts a line at
  the end of the line above. So on a page whose letters are mostly right-to-left, the runner finds the
  lines itself, from the words' baselines (ADR 30's rule: within half a font size, measured across the
  direction of writing), and takes a right-to-left line from right to left, as PDFKit and a reader do.
  A page that reads left to right is taken exactly as pdf.js lists it, as before: finding its lines from
  the baselines too moved the hyphen joining of rule 3 and changed `historical-1827`'s score, so it isn't
  done there.
- The four categories are gated like the others.

## Measured

Full set on macOS, character error rate:

| Category | Pages | OCR    | Copy-paste | Native `tesseract`, same images and model |
| -------- | ----- | ------ | ---------- | ----------------------------------------- |
| Hindi    | 12    | 1.22%  | 1.22%      | 1.25%                                     |
| Urdu     | 12    | 22.04% | 22.01%     | 21.69%                                    |
| Arabic   | 12    | 3.77%  | 3.76%      | 7.00%                                     |
| Chinese  | 12    | 4.92%  | 4.93%      | 4.25%                                     |

All 431 pages: 1.15% (native 2.25%); the 383 pages before were 0.77%. Arabic reads better than the
native tool, which keeps Tesseract's check that drops rows of small specks: ADR 40 found it drops lines
of Arabic, though that it explains this whole gap is not measured.

On Linux (CI) the full set gives Hindi 1.54%, Urdu 23.21%, Arabic 3.85% and Chinese 4.56%, against
native 1.53%, 28.02%, 10.94% and 4.58%. The native tool there is `tesseract` 5.5.0, on macOS 5.5.5.
Chinese reads worse than the native tool on macOS but level with it on Linux, so that gap is not one
ClearScan shows everywhere.

Where the errors are, from the quick set:

- **Urdu**: 18% of the errors are spaces, dropped or added: in Nastaliq, where a word ends is not
  something Tesseract sees reliably. Most of the rest are letters dropped. A missing space still breaks
  search, so it counts.
- **Arabic**: about 40% are the Arabic comma ، read as `,`, `.`, `:` or the letter hamza ء.
- **Chinese**: about 40% are punctuation: curly single quotes read as double ones, and the dash ——
  read as the character 一 ("one").
- **Hindi**: most are an anusvara (ं) added to words the 1919 edition spells without one, such as नही
  for नहीं: the model writes the spelling it knows, not the one printed.

## Consequences

- README, the FAQ and BENCHMARK.md give the measured numbers per script. Urdu in Nastaliq reads poorly
  and is not to be advertised as working well.
- The corpus is 40 MB larger (four categories and their quick-set files, published to the
  `bench-corpus-v1` release). The quick set grows by 16 pages.
- The Chinese fonts hold only the characters their text uses: changing that text means cutting them
  again (`pyftsubset` with `--text-file` and `--layout-features='*'`); the font check fails if that is
  forgotten.
- What a pdf.js viewer (Firefox, and ClearScan's own comparison) copies from these pages is worse than
  the score says: words in visual order, a line per word on a sloping line, and a vowel mark at the end
  of a word as an item of its own (إنّ copies as إن and a stray shadda), which the scoring's rule 5 also
  hides. The sloping lines are the one ClearScan could change: ADR 30 could write the words of a line on
  one baseline. Left for a change of its own, with this benchmark to check it.
- Why Chinese reads 0.7 points worse than the native tool on macOS, and not on Linux, is open; the
  benchmark can now tell whether a change closes the gap.
- Not measured yet: real scans in these scripts (Wikisource has validated Hindi pages), Urdu in Naskh,
  Traditional Chinese and vertical text (ADR 31), Japanese, Korean, Bengali and the other scripts.
- Tests: `tools/bench/score.test.ts` (both rules, `unspaced` scoring, `wer: null`).
