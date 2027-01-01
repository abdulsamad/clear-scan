# Accuracy benchmark

ClearScan is measured on 549 pages with known correct text: 504 simulated scans and 45 real ones,
so the **All** row mostly describes simulated scans. Not in the public download yet: `faint` and `turned-short`
(24 pages).
Lower is better. Numbers below are from the full run on 2026-12-31.

| Category           | What it tests                                                                      | Pages | OCR CER    | OCR WER | Copy-paste CER | Native Tesseract CER |
| ------------------ | ---------------------------------------------------------------------------------- | ----- | ---------- | ------- | -------------- | -------------------- |
| `clean`            | Clean 300 dpi, lossless                                                            | 40    | **0.05%**  | 0.46%   | 0.05%          | 0.05%                |
| `scan-200`         | Typical office scan: 200 dpi JPEG, light noise                                     | 40    | **0.07%**  | 0.47%   | 0.07%          | 0.64%                |
| `lowres-150`       | Low resolution: 150 dpi, slight blur, JPEG q75                                     | 40    | **0.08%**  | 0.51%   | 0.08%          | 0.71%                |
| `noisy`            | Heavy noise: 2% salt-and-pepper, blur                                              | 40    | **0.10%**  | 0.60%   | 0.10%          | 4.10%                |
| `skewed`           | Crooked scan: up to 3 degrees of skew                                              | 40    | **0.09%**  | 0.32%   | 0.09%          | 12.73%               |
| `small-print`      | Small print: 8 pt text at 200 dpi                                                  | 40    | **0.06%**  | 0.40%   | 0.07%          | 0.79%                |
| `two-column`       | Two-column layout (reading order)                                                  | 40    | **0.09%**  | 0.76%   | 0.09%          | 0.64%                |
| `rotated`          | Pages stored with /Rotate 90/180/270                                               | 40    | **0.07%**  | 0.45%   | 0.07%          | 0.64%                |
| `french`           | French text (Hugo), 200 dpi scan                                                   | 12    | **0.10%**  | 0.55%   | 0.10%          | 0.41%                |
| `german`           | German text (Kafka), 200 dpi scan                                                  | 12    | **0.06%**  | 0.47%   | 0.06%          | 0.74%                |
| `spanish`          | Spanish text (Cervantes), 200 dpi scan                                             | 12    | **0.04%**  | 0.21%   | 0.04%          | 0.39%                |
| `portuguese`       | Portuguese text (Machado de Assis), 200 dpi scan                                   | 12    | **0.08%**  | 0.45%   | 0.08%          | 0.72%                |
| `hindi`            | Hindi text (Premchand), 200 dpi scan                                               | 12    | **0.27%**  | 0.94%   | 0.24%          | 1.53%                |
| `urdu`             | Urdu text in Nastaliq (Nazir Ahmad), 200 dpi scan                                  | 12    | **22.09%** | 64.19%  | 22.06%         | 28.02%               |
| `arabic`           | Arabic text (al-Manfaluti), 200 dpi scan                                           | 12    | **2.64%**  | 12.98%  | 2.64%          | 10.94%               |
| `chinese`          | Simplified Chinese text (Lu Xun), 200 dpi scan                                     | 12    | **4.16%**  | -       | 4.18%          | 4.58%                |
| `photo`            | Phone photo: uneven light, a soft shadow, sensor noise                             | 20    | **0.09%**  | 0.46%   | 0.09%          | 18.85%               |
| `bitonal`          | Black-and-white scan: 8 pt text, 200 dpi, 1 bit                                    | 20    | **0.16%**  | 0.92%   | 0.16%          | 0.83%                |
| `faint`            | Faint print: light grey ink on white, 200 dpi scan                                 | 12    | **0.09%**  | 0.46%   | 0.09%          | 1.92%                |
| `turned-short`     | Short pages (12 words) scanned sideways or upside down, no /Rotate                 | 12    | **6.10%**  | 8.33%   | 6.10%          | 57.92%               |
| `register`         | Register entries (codes, e-mails) in 7 pt, every second page smeared, 220 dpi scan | 12    | **3.57%**  | 16.95%  | 3.58%          | 6.34%                |
| `register-columns` | The same register entries in two columns                                           | 12    | **3.65%**  | 12.30%  | 3.65%          | 3.91%                |
| `historical-1827`  | Real 1827 book scan (Wikisource-validated transcription)                           | 15    | **0.70%**  | 3.28%   | 0.70%          | 0.77%                |
| `typescripts`      | Real typewritten reports, 200 dpi black-and-white scans (Wikisource-validated)     | 21    | **7.95%**  | 27.18%  | 7.94%          | 17.62%               |
| `letters`          | Real typed letters, 300 dpi greyscale archive scans (Wikisource-validated)         | 9     | **6.52%**  | 18.82%  | 6.52%          | 24.54%               |
| **All**            |                                                                                    | 549   | **0.82%**  | 2.83%   | 0.82%          | 3.71%                |

- **OCR CER / WER** - character / word error rate of the text ClearScan recognised. Chinese has no
  WER ("-"): it isn't written with spaces between words. The **All** row's WER leaves it out.
- **Copy-paste CER** - error rate of the text a PDF viewer copies out of the output file. It checks
  that the old invisible text was removed and the new layer was placed correctly. Every synthetic page
  carries a deliberately wrong old text layer, as real scans often do. On right-to-left pages the lines
  are found from the words' baselines and taken in reading order: pdf.js, which extracts the text, lists
  their words from left to right, as it does for any right-to-left PDF
  ([ADR 30](docs/adr/0030-right-to-left-layer.md), [ADR 51](docs/adr/0051-non-latin-benchmark.md)).
- **Native Tesseract CER** - the `tesseract` command-line tool (tesseract 5.5.0) with
  its default settings and the same model, on the same page images as ClearScan renders them, before it
  cleans and straightens its own copy and tells ink from paper by the paper around it
  ([ADR 52](docs/adr/0052-noisy-scans.md)). Tesseract has that last setting too. In a check on a Mac on
  2027-01-01 (tesseract 5.5.6, released corpus), turning it on (`thresholding_method=2`) took its error
  rate from 15.87% to 0.06% on `photo` and from 22.63% to 7.83% on `letters`. It made no difference on
  `typescripts` (12.15%) and `skewed` got worse (11.78% to 13.34%).

## Setup

|            |                                                                                     |
| ---------- | ----------------------------------------------------------------------------------- |
| Browser    | chromium 160.0.8195.19 (Playwright's bundled build, headless)                       |
| OCR engine | tesseract.js-core simd-lstm (pinned; relaxed-SIMD builds can vary by CPU)           |
| Model      | tessdata_fast eng @ 874164186573                                                    |
| Corpus     | v1: 25 categories; synthetic categories have 12 to 40 pages each, real ones 9 to 21 |

OCR output depends slightly on how the browser draws scanned images (see
[ADR 3](docs/adr/0003-rendering-determinism.md)), so scores are only compared within one pinned browser.

## Corpus

- **Synthetic pages** - text from public-domain novels (_Pride and Prejudice_, _Frankenstein_; Project
  Gutenberg, boilerplate removed) set in Noto Serif / Noto Sans (SIL OFL), rendered with a seeded random
  generator: noise, blur, JPEG compression, skew, small print, two columns, `/Rotate` pages, the light of a
  phone photo (falling off across the page, a shadow from a corner, sensor grain) and 1-bit black and
  white. Defined in `apps/web/bench/categories.ts`.
- **Register pages** - made-up entries of a register of marks (labels, numbers, codes, e-mail addresses) set
  in Liberation Serif (SIL OFL), every second page smeared as a sheet that moves under the scanner is. Every
  name on them is invented ([ADR 65](docs/adr/0065-missed-lines.md)).
- **Languages** - French (Hugo), German (Kafka), Spanish (Cervantes) and Portuguese (Machado de Assis),
  also from Project Gutenberg, each read with its own model.
- **Other scripts** - Hindi (Premchand, _Sevasadan_, 1919), Urdu (Nazir Ahmad, _Fasana-e-Mubtala_,
  1885), Arabic (al-Manfaluti, _an-Nazarat_) and Simplified Chinese (Lu Xun, _Call to Arms_, 1923), from
  proofread Wikisource transcriptions, set in Noto Devanagari, Noto Nastaliq Urdu (every Urdu page: the
  style most printed Urdu uses), Noto Naskh / Sans Arabic and Noto Serif / Sans SC, at each script's usual
  print size. Their old text layer is Latin junk, as an English-only OCR leaves. Generating the corpus
  fails if any character would be drawn in a system font
  ([ADR 51](docs/adr/0051-non-latin-benchmark.md)).
- **Real scans** - public domain, from Wikimedia Commons, with transcriptions validated by two English
  Wikisource proofreaders, each pinned to the revision checked (`tools/bench/wikisource.ts`): pages of
  _The Mummy_, Volume 1 (1827); typewritten Civil Aeronautics Board accident reports, as their 200 dpi 1-bit
  scans; and typed letters by US federal officials from the Roosevelt papers (US National Archives), 300
  dpi greyscale. Signatures and handwritten notes on the letters aren't in the transcriptions, so they
  aren't in the ground truth either: part of the letters' error rate is ink no OCR should read as text
  ([ADR 52](docs/adr/0052-noisy-scans.md)).
- Ground truth is in `tools/bench/truth/`. The PDFs (about 430 MB) are a GitHub release
  (`bench-corpus-v1`), downloaded and checked against the SHA-256s in
  `tools/bench/corpus-v1.json`.

## Scoring rules

Both the output and the ground truth are normalised before comparison, so the score measures reading
errors rather than typography:

1. Unicode NFKC (expands ligatures such as "fi").
2. Curly quotes become straight quotes; all dash variants become "-"; an ellipsis becomes "...".
3. A hyphen at a line end followed by a lowercase letter is joined ("exam-\nple" becomes "example").
4. Whitespace before `. , ; : ? !` is removed (old typesetting spaced these).
5. Arabic-script vowel marks (harakat, tanwin, shadda, sukun, superscript alef) and the tatweel are
   removed: writing leaves them out at will, and nobody types them to search. Hamza and madda stay.
6. Whitespace next to a Chinese or Japanese character is removed: those scripts don't space words.
7. All whitespace collapses to single spaces. Case is kept.

Rates are micro-averaged: total edits divided by total reference length across all pages of a category.

## Regression gate

There are two runs in CI:

- **Quick set, automatic** (the first 4 pages of each category): on every pull request, and every direct
  push to `main`, that can change what is read (the OCR code, the benchmark, dependencies).
  Merging a pull request doesn't run it again: the pull request already did.
- **Full set, weekly:** every Sunday night (UTC) on `main`, and by hand on a branch that changes how pages
  are read. GitHub stops the weekly run after 60 days without activity in the repository; turn it back on
  in the Actions tab.

The quick set fails if any category's OCR or copy-paste CER rises by more than 0.1 percentage points over
the committed baseline.

Baselines are per operating system, because the browser draws page images slightly differently on each
(see [ADR 3](docs/adr/0003-rendering-determinism.md)): `tools/bench/baseline-pr-linux.json` gates CI
and `tools/bench/baseline-pr-darwin.json` gates local runs on macOS. A local run with no baseline for its
system writes one; in CI a missing baseline fails the gate.

To accept an intended change, refresh both baselines and commit them with the change:

- **macOS** - run `BENCH_UPDATE_BASELINE=1 pnpm bench` and commit `tools/bench/baseline-pr-darwin.json`.
- **Linux (CI)** - push the change. The benchmark job uploads its scores as the `benchmark-pr` artifact
  even when the gate fails; copy them over the Linux baseline and push again:

  ```bash
  gh run download <run-id> -n benchmark-pr -D .cache/benchmark-pr
  cp .cache/benchmark-pr/pr-latest.json tools/bench/baseline-pr-linux.json
  ```

  Check that `platform` in the copied file is `linux` and that only the categories you expected moved.

The full set is gated the same way: in CI (`.github/workflows/full-benchmark.yml`) against
`tools/bench/baseline-full-linux.json`, and on macOS against `tools/bench/baseline-full-darwin.json`.
When a change moves the scores, refresh these too:

- **macOS** - run `BENCH_UPDATE_BASELINE=1 pnpm bench:full` (about 20 minutes) and commit
  `tools/bench/baseline-full-darwin.json`.
- **Linux (CI)** - run the full benchmark on the branch. It uploads its scores as the `benchmark-full`
  artifact even when the gate fails:

  ```bash
  gh workflow run full-benchmark.yml --ref <branch>
  gh run download <run-id> -n benchmark-full -D .cache/benchmark-full
  cp .cache/benchmark-full/tools/bench/results/full-latest.json tools/bench/baseline-full-linux.json
  ```

## Run it yourself

```bash
pnpm bench:fetch            # quick set (node tools/bench/fetch.ts --full for everything)
pnpm bench                  # quick set, gated
pnpm bench:full             # all pages + native Tesseract column (needs `tesseract` on PATH)
pnpm bench:report           # regenerate this file
```

## Known gaps

- **Real scans** are few and old: a book, typewritten reports and typed letters. There are no modern office
  scans and no real phone photos. With so few pages, their rates would move with other pages of the same kind.
- **Tuning**: some settings were chosen on these same pages ([ADR 52](docs/adr/0052-noisy-scans.md),
  [ADR 69](docs/adr/0069-one-grey-second-reading.md)), so new pages may read worse.

- **Skew** is benchmarked up to 3 degrees. Tilted pages are read from a straightened copy
  ([ADR 6](docs/adr/0006-skew-correction.md)); steeper tilts, which Tesseract alone reads as empty, are
  measured from the pixels ([ADR 16](docs/adr/0016-steep-tilt.md)) and tested up to 15 degrees, but
  are not in corpus v1.
- **Pages scanned sideways or upside down** (content turned without `/Rotate`) are read turned
  ([ADR 7](docs/adr/0007-orientation-retry.md)), and **faint print** is read on a second look
  ([ADR 57](docs/adr/0057-faint-ink-short-turns.md)). Both are tested end to end, and have a
  category each (`turned-short`, `faint`), of synthetic pages only.
- **Languages**: English, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic and Simplified
  Chinese. All but English are synthetic pages only, not yet real scans. Urdu is measured in Nastaliq
  only, not Naskh. Other scripts (Traditional Chinese and vertical text, Japanese, Korean, Bengali, ...)
  work in the app but aren't measured.
