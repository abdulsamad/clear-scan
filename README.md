<div align="center">

<img src="apps/web/public/favicon.svg" width="76" height="76" alt="" />

# ClearScan

**Make scanned PDFs searchable and copy-pasteable, entirely in your browser.**

Free, open source, and your files never leave your device.

[![CI](https://github.com/abdulsamad/clear-scan/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/abdulsamad/clear-scan/actions/workflows/ci.yml)
[![Full benchmark](https://github.com/abdulsamad/clear-scan/actions/workflows/full-benchmark.yml/badge.svg?branch=main)](BENCHMARK.md)
[![Languages: 123](https://img.shields.io/badge/languages-123-356ef6)](#features)
[![License: MIT](https://img.shields.io/badge/license-MIT-356ef6)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/app-dark.jpg" />
  <img src="docs/media/app-light.jpg" width="720" alt="ClearScan in the browser: one PDF finished with download buttons for the searchable PDF and its text, a second one part-way through with a progress bar" />
</picture>

</div>

## Why

Many scanned PDFs already have a hidden text layer, but it is often bad OCR: garbled words and broken
copy-paste. ClearScan removes that layer, reads every page again with Tesseract, and writes a fresh one into
the **same PDF**. The page images are never touched, so the document looks exactly like the original.

## Features

- **Private** - all the reading happens in your browser. [What is counted](#privacy).
- **Accurate** - <!-- bench:summary -->0.04% of characters wrong on simulated office scans, about 6% on old real ones.
  [Measured](#accuracy) on 549 pages.<!-- /bench -->
- **123 languages** - mix up to 4 in one document.
- **PDFs and photos** - scans, JPG, PNG and WebP images, and password-protected PDFs, whose password it can
  also remove if you know it.
- **Hard scans** - crooked, faint, noisy and sideways pages.
- **Check the result** - compare each page with its scan, find words, and see which ones the OCR was unsure of.
- **Big jobs** - several files at once, tested up to 1,244 pages. Close the tab and continue later.
- **Works offline** - after the first visit, and it installs as an app.

<details>
<summary><b>On a phone</b></summary>
<br />
<p align="center">
  <img src="apps/web/public/screenshot-start.jpg" width="230" alt="The start page on a phone, with a button to choose PDFs or images" />
  <img src="apps/web/public/screenshot-done.jpg" width="230" alt="A finished file on a phone, with its downloads and a confidence chart" />
  <img src="apps/web/public/screenshot-compare.jpg" width="230" alt="The comparison on a phone, with a found word marked on the scanned page" />
</p>
</details>

## Accuracy

<!-- bench:accuracy -->

Characters read wrong, on test pages with known text. Lower is better. Of the 549 pages, 504 are simulated scans and
45 are real: a book from 1827, typewritten reports and typed letters.

|                                           | ClearScan    | Tesseract command line |
| ----------------------------------------- | ------------ | ---------------------- |
| Office scan, 200 dpi (simulated)          | **0.04%**    | 0.53%                  |
| Crooked scan, up to 3 degrees (simulated) | **0.03%**    | 11.77%                 |
| Phone photo lighting (simulated)          | **0.05%**    | 15.87%                 |
| Real book from 1827                       | **0.70%**    | 0.79%                  |
| Real typewritten reports, 1-bit scans     | **7.95%**    | 12.23%                 |
| **All 45 real pages**                     | **about 6%** | about 11%              |
| **All 549 pages**                         | **0.78%**    | 3.08%                  |

Both use the same models and page images, the command line (version 5.5.6) with its default settings.

<!-- /bench -->

ClearScan also cleans and straightens its copy of each page, and tells ink from paper by the paper around it.
Tesseract has that last setting too (`thresholding_method=2`), and turning it on closes most of the gap on the photos
and typed letters. On the 1827 book the two are too close to call.

Results for every category and language, the method and how to run it yourself are in [BENCHMARK.md](BENCHMARK.md).

**Speed:** about 1-2 seconds per page depending on the device (0.7 on an 8-core Apple Silicon Mac), so 15-40 minutes
per 1,000 pages. Keep the tab visible while it runs, as browsers slow hidden tabs down a lot.

## Privacy

- **Your files never leave your device.** The page's Content-Security-Policy lets it connect only to the site itself,
  one pinned folder of language models and Cloudflare's page view counter.
- **What I count:** page views, with Cloudflare Web Analytics, and finished conversions, with a few rough numbers.
  Neither includes your files, their names or their text. If Global Privacy Control (a browser setting that
  asks sites not to sell or share your data) is on, I skip both. Exactly what is sent:
  [page views](docs/adr/0076-page-views.md), [conversions](docs/adr/0013-anonymous-usage-counter.md).

## How it works

```mermaid
flowchart LR
  A[Scanned PDF] --> B[Draw each page<br/>PDF.js]
  B --> C[Read it<br/>Tesseract, in parallel]
  C --> D[Remove the old<br/>hidden text]
  D --> E[Add the new layer<br/>pdf-lib]
  E --> F[Searchable PDF]
```

Everything runs in the browser, with Tesseract as WebAssembly in Web Workers. Reading and writing are separate
steps, so finished pages are saved and a job can resume. Pages that already have real text are kept as they are.

The full design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the reasons behind it in
[docs/adr](docs/adr).

## Limitations

- **Poor scans still lose text.** Old typewritten reports had about one character in thirteen wrong.
- **Handwriting** isn't read well.
- **Urdu in Nastaliq**, the style most printed Urdu uses, reads poorly: about one character in five is wrong.
- **HEIC and TIFF** images aren't supported. Save them as JPG or PNG first.
- **Phones** struggle with large files. Use a laptop or desktop for those.

<details>
<summary><b>More limits</b></summary>

- Accuracy is measured in English, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic and Simplified Chinese,
  all but English on simulated pages only. Other languages work but aren't measured yet.
- Tilted scans are benchmarked up to 3 degrees and tested up to 15. From about 20 degrees, text in the corners can be
  missed.
- About one in twenty pages of only a few words, scanned upside down, comes out as junk.
- Print less than about a tenth darker than its paper isn't read. Such a page is listed as worth checking.
- PDFs that open without a password, but whose owner forbids changes or copying text, can't be converted.
- Progress isn't saved for a PDF that needs a password, so keep the tab open until you have downloaded it.

</details>

## Run locally

Needs Node 22+ and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm dev        # http://localhost:5173
```

The OCR pipeline is in [`packages/core`](packages/core) (no UI) and the website in [`apps/web`](apps/web).

## Contributing

Bug reports, fixes and ideas are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the checks and how the
code is organised.

## License

[MIT](LICENSE). Built on [Tesseract](https://github.com/tesseract-ocr/tesseract),
[Tesseract.js](https://github.com/naptha/tesseract.js), [PDF.js](https://github.com/mozilla/pdf.js) and
[pdf-lib](https://github.com/Hopding/pdf-lib), which keep their own licenses: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
