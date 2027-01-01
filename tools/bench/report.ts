// Writes BENCHMARK.md and README's measured parts from the published results (ADR 80): `pnpm bench:report`.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { figureValues, fillFigures, type FullResults } from '../../apps/web/vite/figures.ts';
import brand from '../../brand.json' with { type: 'json' };
import { manifestPath, publishedPath, repoRoot } from './paths.ts';

/** README's parts, between `<!-- bench:name -->` and `<!-- /bench -->`. */
const README_PARTS: Record<string, string> = {
  summary: `%BENCH_SCAN_200_CER% of characters wrong on simulated office scans, about %BENCH_REAL_CER_ROUND% on old real ones.
  [Measured](#accuracy) on %BENCH_ALL_PAGES% pages.`,
  accuracy: `

Characters read wrong, on test pages with known text. Lower is better. Of the %BENCH_ALL_PAGES% pages, %BENCH_SIMULATED_PAGES% are simulated scans and
%BENCH_REAL_PAGES% are real: a book from 1827, typewritten reports and typed letters.

| | ${brand.name} | Tesseract command line |
|---|---|---|
| Office scan, 200 dpi (simulated) | **%BENCH_SCAN_200_CER%** | %BENCH_SCAN_200_TESSERACT_CER% |
| Crooked scan, up to 3 degrees (simulated) | **%BENCH_SKEWED_CER%** | %BENCH_SKEWED_TESSERACT_CER% |
| Phone photo lighting (simulated) | **%BENCH_PHOTO_CER%** | %BENCH_PHOTO_TESSERACT_CER% |
| Real book from 1827 | **%BENCH_HISTORICAL_1827_CER%** | %BENCH_HISTORICAL_1827_TESSERACT_CER% |
| Real typewritten reports, 1-bit scans | **%BENCH_TYPESCRIPTS_CER%** | %BENCH_TYPESCRIPTS_TESSERACT_CER% |
| **All %BENCH_REAL_PAGES% real pages** | **about %BENCH_REAL_CER_ROUND%** | about %BENCH_REAL_TESSERACT_CER_ROUND% |
| **All %BENCH_ALL_PAGES% pages** | **%BENCH_ALL_CER%** | %BENCH_ALL_TESSERACT_CER% |

Both use the same models and page images, the command line (version %BENCH_TESSERACT_VERSION%) with its default settings.

`,
};

/** README with its measured parts written again. A part that is missing, unknown or there twice throws. */
export function readmeText(readme: string, r: FullResults): string {
  const values = figureValues(r);
  const left = new Map(Object.entries(README_PARTS));
  const text = readme.replace(
    /(<!-- bench:(\w+) -->)[\s\S]*?(<!-- \/bench -->)/g,
    (_match, open: string, name: string, close: string) => {
      const part = left.get(name);
      if (part === undefined) throw new Error(`README.md: unknown or repeated part bench:${name}`);
      left.delete(name);
      return open + fillFigures(part, values) + close;
    },
  );
  if (left.size) throw new Error(`README.md: no part bench:${[...left.keys()].join(', bench:')}`);
  return text;
}

export interface Corpus {
  version: number;
  categories: { id: string; source?: string }[];
}

export function benchmarkText(r: FullResults, manifest: Corpus): string {
  const pct = (n: number | null) => (n === null ? '-' : `${n.toFixed(2)}%`);
  const rows = Object.entries(r.categories)
    .map(
      ([id, c]) =>
        `| \`${id}\` | ${c.description} | ${c.ocr.pages} | **${pct(c.ocr.cer)}** | ${pct(c.ocr.wer)} | ${pct(c.layer.cer)} | ${pct(c.reference.cer)} | ${pct(c.referenceLocal.cer)} |`,
    )
    .join('\n');
  const { overall: o, real } = r;

  const all = Object.entries(r.categories);
  const realIds = new Set(manifest.categories.filter((c) => c.source).map((c) => c.id));
  const released = new Set(manifest.categories.map((c) => c.id));
  const sizes = (wanted: (id: string) => boolean) =>
    all.filter(([id]) => wanted(id)).map(([, c]) => c.ocr.pages);
  const sum = (pages: number[]) => pages.reduce((total, n) => total + n, 0);
  const range = (pages: number[]) => `${Math.min(...pages)} to ${Math.max(...pages)}`;
  const realSizes = sizes((id) => realIds.has(id));
  const simulatedSizes = sizes((id) => !realIds.has(id));
  const unreleased = all.filter(([id]) => !released.has(id));
  const unreleasedNote = unreleased.length
    ? ` Not in the public download yet: ${unreleased.map(([id]) => `\`${id}\``).join(' and ')}
(${sum(unreleased.map(([, c]) => c.ocr.pages))} pages).`
    : '';

  // Said in words too: a reader of the bold column alone would miss it.
  const ahead = all.filter(([, c]) =>
    [c.reference, c.referenceLocal].some((native) => native.cer < c.ocr.cer),
  );
  const aheadNote = ahead.length
    ? `\n\nThe command line, one way or the other, did better than ${brand.name} on ${ahead.map(([id]) => `\`${id}\``).join(', ')}.`
    : '';

  return `# Accuracy benchmark

${brand.name} is measured on ${o.ocr.pages} pages with known correct text: ${sum(simulatedSizes)} simulated scans and ${sum(realSizes)} real ones,
so the **All** row mostly describes simulated scans.${unreleasedNote}
Lower is better. Numbers below are from the full run on ${r.date}.

| Category | What it tests | Pages | OCR CER | OCR WER | Copy-paste CER | Tesseract CER | Tesseract, local threshold CER |
|---|---|---|---|---|---|---|---|
${rows}
| **All** | | ${o.ocr.pages} | **${pct(o.ocr.cer)}** | ${pct(o.ocr.wer)} | ${pct(o.layer.cer)} | ${pct(o.reference.cer)} | ${pct(o.referenceLocal.cer)} |
| **Real scans** | | ${real.ocr.pages} | **${pct(real.ocr.cer)}** | ${pct(real.ocr.wer)} | ${pct(real.layer.cer)} | ${pct(real.reference.cer)} | ${pct(real.referenceLocal.cer)} |

- **OCR CER / WER** - character / word error rate of the text ${brand.name} recognised. Chinese has no
  WER ("-"): it isn't written with spaces between words. The **All** row's WER leaves it out.
- **Copy-paste CER** - error rate of the text a PDF viewer copies out of the output file. It checks
  that the old invisible text was removed and the new layer was placed correctly. Every synthetic page
  carries a deliberately wrong old text layer, as real scans often do. On right-to-left pages the lines
  are found from the words' baselines and taken in reading order: pdf.js, which extracts the text, lists
  their words from left to right, as it does for any right-to-left PDF
  ([ADR 30](docs/adr/0030-right-to-left-layer.md), [ADR 51](docs/adr/0051-non-latin-benchmark.md)).
- **Tesseract CER** - the \`tesseract\` command-line tool (${r.referenceTesseract}) with its default
  settings and the same model, on the same page images as ${brand.name} renders them, before it cleans and
  straightens its own copy ([ADR 52](docs/adr/0052-noisy-scans.md)).
- **Tesseract, local threshold CER** - the same with \`thresholding_method=2\`, which tells ink from paper by the
  paper around it, as ${brand.name} does.${aheadNote}

## Setup

| | |
|---|---|
| Browser | ${r.browser} (Playwright's bundled build, headless) |
| OCR engine | ${r.tesseractCore} (pinned; relaxed-SIMD builds can vary by CPU) |
| Model | ${r.model} |
| Corpus | v${manifest.version}: ${all.length} categories; synthetic categories have ${range(simulatedSizes)} pages each, real ones ${range(realSizes)} |

OCR output depends slightly on how the browser draws scanned images (see
[ADR 3](docs/adr/0003-rendering-determinism.md)), so scores are only compared within one pinned browser.

## Corpus

- **Synthetic pages** - text from public-domain novels (*Pride and Prejudice*, *Frankenstein*; Project
  Gutenberg, boilerplate removed) set in Noto Serif / Noto Sans (SIL OFL), rendered with a seeded random
  generator: noise, blur, JPEG compression, skew, small print, two columns, \`/Rotate\` pages, the light of a
  phone photo (falling off across the page, a shadow from a corner, sensor grain) and 1-bit black and
  white. Defined in \`apps/web/bench/categories.ts\`.
- **Register pages** - made-up entries of a register of marks (labels, numbers, codes, e-mail addresses) set
  in Liberation Serif (SIL OFL), every second page smeared as a sheet that moves under the scanner is. Every
  name on them is invented ([ADR 65](docs/adr/0065-missed-lines.md)).
- **Languages** - French (Hugo), German (Kafka), Spanish (Cervantes) and Portuguese (Machado de Assis),
  also from Project Gutenberg, each read with its own model.
- **Other scripts** - Hindi (Premchand, *Sevasadan*, 1919), Urdu (Nazir Ahmad, *Fasana-e-Mubtala*,
  1885), Arabic (al-Manfaluti, *an-Nazarat*) and Simplified Chinese (Lu Xun, *Call to Arms*, 1923), from
  proofread Wikisource transcriptions, set in Noto Devanagari, Noto Nastaliq Urdu (every Urdu page: the
  style most printed Urdu uses), Noto Naskh / Sans Arabic and Noto Serif / Sans SC, at each script's usual
  print size. Their old text layer is Latin junk, as an English-only OCR leaves. Generating the corpus
  fails if any character would be drawn in a system font
  ([ADR 51](docs/adr/0051-non-latin-benchmark.md)).
- **Real scans** - public domain, from Wikimedia Commons, with transcriptions validated by two English
  Wikisource proofreaders, each pinned to the revision checked (\`tools/bench/wikisource.ts\`): pages of
  *The Mummy*, Volume 1 (1827); typewritten Civil Aeronautics Board accident reports, as their 200 dpi 1-bit
  scans; and typed letters by US federal officials from the Roosevelt papers (US National Archives), 300
  dpi greyscale. Signatures and handwritten notes on the letters aren't in the transcriptions, so they
  aren't in the ground truth either: part of the letters' error rate is ink no OCR should read as text
  ([ADR 52](docs/adr/0052-noisy-scans.md)).
- Ground truth is in \`tools/bench/truth/\`. The PDFs (about 450 MB) are a GitHub release
  (\`bench-corpus-v${manifest.version}\`), downloaded and checked against the SHA-256s in
  \`tools/bench/corpus-v${manifest.version}.json\`.

## Scoring rules

Both the output and the ground truth are normalised before comparison, so the score measures reading
errors rather than typography:

1. Unicode NFKC (expands ligatures such as "fi").
2. Curly quotes become straight quotes; all dash variants become "-"; an ellipsis becomes "...".
3. A hyphen at a line end followed by a lowercase letter is joined ("exam-\\nple" becomes "example").
4. Whitespace before \`. , ; : ? !\` is removed (old typesetting spaced these).
5. Arabic-script vowel marks (harakat, tanwin, shadda, sukun, superscript alef) and the tatweel are
   removed: writing leaves them out at will, and nobody types them to search. Hamza and madda stay.
6. Whitespace next to a Chinese or Japanese character is removed: those scripts don't space words.
7. All whitespace collapses to single spaces. Case is kept.

Rates are micro-averaged: total edits divided by total reference length across all pages of a category.

## Regression gate

There are two runs in CI:

- **Quick set, automatic** (the first 4 pages of each category): on every pull request, and every direct
  push to \`main\`, that can change what is read (the OCR code, the benchmark, dependencies).
  Merging a pull request doesn't run it again: the pull request already did.
- **Full set, weekly:** every Sunday night (UTC) on \`main\`, and by hand on a branch that changes how pages
  are read. GitHub stops the weekly run after 60 days without activity in the repository; turn it back on
  in the Actions tab.

The quick set fails if any category's OCR or copy-paste CER rises by more than 0.1 percentage points over
the committed baseline.

Baselines are per operating system, because the browser draws page images slightly differently on each
(see [ADR 3](docs/adr/0003-rendering-determinism.md)): \`tools/bench/baseline-pr-linux.json\` gates CI
and \`tools/bench/baseline-pr-darwin.json\` gates local runs on macOS. A local run with no baseline for its
system writes one; in CI a missing baseline fails the gate.

To accept an intended change, refresh both baselines and commit them with the change:

- **macOS** - run \`BENCH_UPDATE_BASELINE=1 pnpm bench\` and commit \`tools/bench/baseline-pr-darwin.json\`.
- **Linux (CI)** - push the change. The benchmark job uploads its scores as the \`benchmark-pr\` artifact
  even when the gate fails; copy them over the Linux baseline and push again:

  \`\`\`bash
  gh run download <run-id> -n benchmark-pr -D .cache/benchmark-pr
  cp .cache/benchmark-pr/pr-latest.json tools/bench/baseline-pr-linux.json
  \`\`\`

  Check that \`platform\` in the copied file is \`linux\` and that only the categories you expected moved.

The full set is gated the same way: in CI (\`.github/workflows/full-benchmark.yml\`) against
\`tools/bench/baseline-full-linux.json\`, and on macOS against \`tools/bench/baseline-full-darwin.json\`.
When a change moves the scores, refresh these too:

- **macOS** - run \`BENCH_UPDATE_BASELINE=1 pnpm bench:full\` (about 20 minutes) and commit
  \`tools/bench/baseline-full-darwin.json\`.
- **Linux (CI)** - run the full benchmark on the branch. It uploads its scores as the \`benchmark-full\`
  artifact even when the gate fails:

  \`\`\`bash
  gh workflow run full-benchmark.yml --ref <branch>
  gh run download <run-id> -n benchmark-full -D .cache/benchmark-full
  cp .cache/benchmark-full/full-latest.json tools/bench/baseline-full-linux.json
  pnpm bench:report
  \`\`\`

## Published figures

Every figure here, in README and on the site comes from \`tools/bench/baseline-full-linux.json\`
([ADR 80](docs/adr/0080-published-figures.md)). The weekly run only compares: its summary page on GitHub says
when a figure changed. \`pnpm bench:update\` then takes that run's scores, shows what changed and, if you
agree, opens a pull request or updates the one already open.

## Run it yourself

\`\`\`bash
pnpm bench:fetch            # quick set (node tools/bench/fetch.ts --full for everything)
pnpm bench                  # quick set, gated
pnpm bench:full             # all pages + the two Tesseract columns (needs \`tesseract\` on PATH)
pnpm bench:report           # write this file and README's figures from the published scores
\`\`\`

## Known gaps

- **Real scans** are few and old: a book, typewritten reports and typed letters. There are no modern office
  scans and no real phone photos. With so few pages, their rates would move with other pages of the same kind.
- **Tuning**: some settings were chosen on these same pages ([ADR 52](docs/adr/0052-noisy-scans.md),
  [ADR 69](docs/adr/0069-one-grey-second-reading.md)), so new pages may read worse.

- **Skew** is benchmarked up to 3 degrees. Tilted pages are read from a straightened copy
  ([ADR 6](docs/adr/0006-skew-correction.md)); steeper tilts, which Tesseract alone reads as empty, are
  measured from the pixels ([ADR 16](docs/adr/0016-steep-tilt.md)) and tested up to 15 degrees, but
  are not in corpus v1.
- **Pages scanned sideways or upside down** (content turned without \`/Rotate\`) are read turned
  ([ADR 7](docs/adr/0007-orientation-retry.md)), and **faint print** is read on a second look
  ([ADR 57](docs/adr/0057-faint-ink-short-turns.md)). Both are tested end to end, and have a
  category each (\`turned-short\`, \`faint\`), of synthetic pages only.
- **Languages**: English, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic and Simplified
  Chinese. All but English are synthetic pages only, not yet real scans. Urdu is measured in Nastaliq
  only, not Naskh. Other scripts (Traditional Chinese and vertical text, Japanese, Korean, Bengali, ...)
  work in the app but aren't measured.
`;
}

/** Both files as they should be for `r`, formatted as `pnpm format` would. */
export async function publishedFiles(r: FullResults): Promise<Record<string, string>> {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Corpus;
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  const options = { ...(await resolveConfig(join(repoRoot, 'README.md'))), parser: 'markdown' };
  return {
    'BENCHMARK.md': await format(benchmarkText(r, manifest), options),
    'README.md': await format(readmeText(readme, r), options),
  };
}

if (import.meta.main) {
  const results = JSON.parse(readFileSync(publishedPath, 'utf8')) as FullResults;
  for (const [file, text] of Object.entries(await publishedFiles(results))) {
    writeFileSync(join(repoRoot, file), text);
    console.log(`${file} written`);
  }
}
