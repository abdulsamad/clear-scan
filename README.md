# ClearScan

Make scanned PDFs searchable and copy-pasteable - entirely in your browser.

**Live:** https://clearscan-ocr.pages.dev

Many scanned PDFs already carry a hidden text layer, but it's often bad OCR: garbled words, wrong
characters, broken copy-paste. ClearScan throws that layer away, re-reads every page with Tesseract,
and writes a fresh, accurate text layer back into the **same PDF**. The page images are never touched,
so the document looks exactly like the original.

- **Private by design** - files never leave your computer. There is no server; the page's
  Content-Security-Policy blocks any connection to another origin, so a PDF can't be uploaded anywhere.
- **Same quality as desktop OCR** - it does what `ocrmypdf --redo-ocr --oversample 300 -l eng` does,
  with the same Tesseract engine and model.
- **Big files** - tested on a 1,244-page, 116 MB scanned journal.
- **Batch** - drop several PDFs at once; each gets a searchable PDF and a `.txt` with the text.
- **Static site** - plain HTML/JS, no build step, no backend to maintain.

## How it works

For each page:

1. **Render** the page at 300 dpi with [PDF.js](https://github.com/mozilla/pdf.js)
   (including JPEG 2000 and JBIG2 scans, via its WebAssembly decoders).
2. **Recognise** it with [Tesseract.js](https://github.com/naptha/tesseract.js) - Tesseract's LSTM
   engine compiled to WebAssembly, running in several Web Workers in parallel.
3. **Get Tesseract's own text-only PDF layer** for the page (the same renderer the Tesseract CLI uses),
   so word positions, spacing and line order match what desktop tools produce.
4. **Strip the old invisible text** (text render mode 3) from the original page's content streams,
   including inside Form XObjects. Visible content is left alone.
5. **Overlay the new layer** with [pdf-lib](https://github.com/Hopding/pdf-lib), handling crop boxes and
   rotated pages (90/180/270).

The pipeline lives in [`packages/core`](packages/core/src/pipeline.ts) (no UI, reusable); the website is
[`apps/web`](apps/web). Recognition and assembly are separate phases, so results can be stored and resumed.

### Accuracy

Measured on a public benchmark of 335 scanned pages with known correct text: 8 synthetic categories
(noise, low resolution, skew, small print, columns, rotation) plus real pages of an 1827 book with
human-validated transcriptions. Character error rate, lower is better:

|                             | ClearScan | Native `tesseract` CLI, same images and model |
| --------------------------- | --------- | --------------------------------------------- |
| Typical 200 dpi office scan | 2.16%     | 2.15%                                         |
| Real 1827 book scan         | 0.85%     | 0.83%                                         |
| Two-column layout           | 2.51%     | 2.53%                                         |
| All 335 pages               | 4.81%     | 4.45% (the gap is all skewed scans)           |

The text you copy out of the output PDF scores the same as the OCR itself, and pages stay
pixel-identical to the input. Full results, method and how to reproduce: [BENCHMARK.md](BENCHMARK.md).
Every pull request is checked against this benchmark.

The model is `tessdata_fast` English. The larger `tessdata_best` (int) model read the letter `O` as `0`
inside IDs much more often on real scans, so it isn't used.

### Speed

About 1-2 seconds per page depending on the computer (roughly 0.7 s/page on an 8-core Apple Silicon Mac),
so 15-40 minutes per 1,000 pages. **Keep the tab visible while it runs** - browsers heavily throttle
hidden or minimized tabs, and the page warns if that happened.

## Limitations

- English only for now (more languages are on the roadmap).
- Skewed scans are the weakest case (see [BENCHMARK.md](BENCHMARK.md)); automatic deskew is planned.
- Password-protected / encrypted PDFs aren't supported.
- Every page is OCR'd. On born-digital pages that already have real text, you'd get that text twice.
- The output can be somewhat larger than the input (each page carries its own small glyph-less font).
- Phones will struggle with large files; use a laptop or desktop.

## Run locally

Needs Node 22+ and [pnpm](https://pnpm.io):

```bash
pnpm install
pnpm dev
```

Then open http://localhost:5173. See [CONTRIBUTING.md](CONTRIBUTING.md) for tests and how the code is organised.

## Deploy

It's a static site. `pnpm build` writes it to `apps/web/dist`; host that folder anywhere.

**Cloudflare Pages (Git integration):** build command `pnpm build`, build output directory
`apps/web/dist`. `apps/web/public/_headers` sets the security headers and a one-year cache for the
content-hashed `/assets/` and version-pinned `/lib/` files.

**Cloudflare Pages (manual):**

```bash
pnpm build
npx wrangler pages deploy apps/web/dist --project-name <your-project> --branch main
```

## Libraries and models

Libraries come from npm at exact versions; the build copies the files they load at runtime (workers,
WebAssembly, pdf.js data) into versioned folders such as `/lib/pdfjs-dist@6.5.438/`, so upgrading a
library changes its URL and the one-year browser cache stays safe. OCR models come from a pinned
[tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) commit and are checked against SHA-256
hashes in `packages/core/src/langs/manifest.json`. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Credits

Created by **Abdul Samad**.

Built on [Tesseract](https://github.com/tesseract-ocr/tesseract),
[Tesseract.js](https://github.com/naptha/tesseract.js), [PDF.js](https://github.com/mozilla/pdf.js) and
[pdf-lib](https://github.com/Hopding/pdf-lib).

## License

[MIT](LICENSE). Bundled third-party components keep their own licenses - see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
