# Accuracy benchmark

ClearScan is measured on 549 pages with known correct text: 504 simulated scans and 45 real ones,
so the **All** row mostly describes simulated scans.
Lower is better. Numbers below are from the full run on 2027-01-01.

| Category           | What it tests                                                                      | Pages | OCR CER    | OCR WER | Copy-paste CER | Tesseract CER | Tesseract, local threshold CER |
| ------------------ | ---------------------------------------------------------------------------------- | ----- | ---------- | ------- | -------------- | ------------- | ------------------------------ |
| `clean`            | Clean 300 dpi, lossless                                                            | 40    | **0.04%**  | 0.34%   | 0.04%          | 0.04%         | 0.04%                          |
| `scan-200`         | Typical office scan: 200 dpi JPEG, light noise                                     | 40    | **0.04%**  | 0.30%   | 0.04%          | 0.53%         | 0.49%                          |
| `lowres-150`       | Low resolution: 150 dpi, slight blur, JPEG q75                                     | 40    | **0.06%**  | 0.35%   | 0.06%          | 0.60%         | 0.59%                          |
| `noisy`            | Heavy noise: 2% salt-and-pepper, blur                                              | 40    | **0.06%**  | 0.35%   | 0.06%          | 2.87%         | 2.78%                          |
| `skewed`           | Crooked scan: up to 3 degrees of skew                                              | 40    | **0.03%**  | 0.17%   | 0.03%          | 11.77%        | 13.34%                         |
| `small-print`      | Small print: 8 pt text at 200 dpi                                                  | 40    | **0.05%**  | 0.28%   | 0.05%          | 0.61%         | 0.60%                          |
| `two-column`       | Two-column layout (reading order)                                                  | 40    | **0.04%**  | 0.28%   | 0.05%          | 0.56%         | 0.55%                          |
| `rotated`          | Pages stored with /Rotate 90/180/270                                               | 40    | **0.04%**  | 0.29%   | 0.04%          | 0.54%         | 0.51%                          |
| `french`           | French text (Hugo), 200 dpi scan                                                   | 12    | **0.07%**  | 0.36%   | 0.07%          | 0.36%         | 0.39%                          |
| `german`           | German text (Kafka), 200 dpi scan                                                  | 12    | **0.02%**  | 0.18%   | 0.03%          | 0.46%         | 0.46%                          |
| `spanish`          | Spanish text (Cervantes), 200 dpi scan                                             | 12    | **0.04%**  | 0.15%   | 0.04%          | 0.35%         | 0.33%                          |
| `portuguese`       | Portuguese text (Machado de Assis), 200 dpi scan                                   | 12    | **0.05%**  | 0.24%   | 0.06%          | 0.47%         | 0.57%                          |
| `hindi`            | Hindi text (Premchand), 200 dpi scan                                               | 12    | **0.23%**  | 0.85%   | 0.23%          | 1.26%         | 1.29%                          |
| `urdu`             | Urdu text in Nastaliq (Nazir Ahmad), 200 dpi scan                                  | 12    | **21.83%** | 63.37%  | 21.80%         | 21.24%        | 21.34%                         |
| `arabic`           | Arabic text (al-Manfaluti), 200 dpi scan                                           | 12    | **1.87%**  | 8.89%   | 1.87%          | 6.94%         | 4.53%                          |
| `chinese`          | Simplified Chinese text (Lu Xun), 200 dpi scan                                     | 12    | **4.44%**  | -       | 4.46%          | 4.23%         | 4.91%                          |
| `photo`            | Phone photo: uneven light, a soft shadow, sensor noise                             | 20    | **0.05%**  | 0.28%   | 0.05%          | 15.87%        | 0.06%                          |
| `bitonal`          | Black-and-white scan: 8 pt text, 200 dpi, 1 bit                                    | 20    | **0.10%**  | 0.54%   | 0.11%          | 0.64%         | 0.64%                          |
| `faint`            | Faint print: light grey ink on white, 200 dpi scan                                 | 12    | **0.06%**  | 0.32%   | 0.06%          | 2.94%         | 100.00%                        |
| `turned-short`     | Short pages (12 words) scanned sideways or upside down, no /Rotate                 | 12    | **12.08%** | 16.67%  | 12.08%         | 57.79%        | 56.62%                         |
| `register`         | Register entries (codes, e-mails) in 7 pt, every second page smeared, 220 dpi scan | 12    | **3.59%**  | 17.09%  | 3.60%          | 6.18%         | 3.53%                          |
| `register-columns` | The same register entries in two columns                                           | 12    | **3.68%**  | 12.30%  | 3.68%          | 3.59%         | 2.62%                          |
| `historical-1827`  | Real 1827 book scan (Wikisource-validated transcription)                           | 15    | **0.70%**  | 3.28%   | 0.70%          | 0.79%         | 0.77%                          |
| `typescripts`      | Real typewritten reports, 200 dpi black-and-white scans (Wikisource-validated)     | 21    | **7.95%**  | 27.18%  | 7.94%          | 12.23%        | 12.23%                         |
| `letters`          | Real typed letters, 300 dpi greyscale archive scans (Wikisource-validated)         | 9     | **6.52%**  | 18.82%  | 6.52%          | 22.61%        | 7.94%                          |
| **All**            |                                                                                    | 549   | **0.78%**  | 2.57%   | 0.78%          | 3.08%         | 4.58%                          |
| **Real scans**     |                                                                                    | 45    | **6.18%**  | 20.94%  | 6.17%          | 10.58%        | 9.24%                          |

- **OCR CER / WER** - character / word error rate of the text ClearScan recognised. Chinese has no
  WER ("-"): it isn't written with spaces between words. The **All** row's WER leaves it out.
- **Copy-paste CER** - error rate of the text a PDF viewer copies out of the output file. It checks
  that the old invisible text was removed and the new layer was placed correctly. Every synthetic page
  carries a deliberately wrong old text layer, as real scans often do. On right-to-left pages the lines
  are found from the words' baselines and taken in reading order: pdf.js, which extracts the text, lists
  their words from left to right, as it does for any right-to-left PDF
  ([ADR 30](docs/adr/0030-right-to-left-layer.md), [ADR 51](docs/adr/0051-non-latin-benchmark.md)).
- **Tesseract CER** - the `tesseract` command-line tool (tesseract 5.5.6) with its default
  settings and the same model, on the same page images as ClearScan renders them, before it cleans and
  straightens its own copy ([ADR 52](docs/adr/0052-noisy-scans.md)).
- **Tesseract, local threshold CER** - the same with `thresholding_method=2`, which tells ink from paper by the
  paper around it, as ClearScan does.

The command line, one way or the other, did better than ClearScan on `urdu`, `chinese`, `register`, `register-columns`.

## Setup

|            |                                                                                     |
| ---------- | ----------------------------------------------------------------------------------- |
| Browser    | chromium 161.0.8219.4 (Playwright's bundled build, headless)                        |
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
- Ground truth is in `tools/bench/truth/`. The PDFs (about 450 MB) are a GitHub release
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
  cp .cache/benchmark-full/full-latest.json tools/bench/baseline-full-linux.json
  pnpm bench:report
  ```

## Published figures

Every figure here, in README and on the site comes from `tools/bench/baseline-full-linux.json`
([ADR 80](docs/adr/0080-published-figures.md)). The weekly run only compares: its summary page on GitHub says
when a figure changed. `pnpm bench:update` then takes that run's scores, shows what changed and, if you
agree, opens a pull request or updates the one already open.

## Run it yourself

```bash
pnpm bench:fetch            # quick set (node tools/bench/fetch.ts --full for everything)
pnpm bench                  # quick set, gated
pnpm bench:full             # all pages + the two Tesseract columns (needs `tesseract` on PATH)
pnpm bench:report           # write this file and README's figures from the published scores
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
