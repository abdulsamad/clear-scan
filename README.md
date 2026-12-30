<p align="center">
  <img src="apps/web/public/favicon.svg" width="76" height="76" alt="" />
</p>

<h1 align="center">ClearScan</h1>

<p align="center">Make scanned PDFs searchable and copy-pasteable - entirely in your browser.</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/app-dark.jpg" />
    <img src="docs/media/app-light.jpg" width="680" alt="ClearScan in the browser: one PDF finished with download buttons for the searchable PDF and its text, a second one part-way through with a progress bar" />
  </picture>
</p>

Many scanned PDFs already carry a hidden text layer, but it's often bad OCR: garbled words, wrong
characters, broken copy-paste. ClearScan throws that layer away, re-reads every page with Tesseract,
and writes a fresh, accurate text layer back into the **same PDF**. The page images are never touched,
so the document looks exactly like the original.

- **Private by design** - files never leave your computer; all OCR happens in your browser. The page's
  Content-Security-Policy allows only the site itself and one outside source: a language model you picked
  that the site doesn't host, from one pinned folder on jsDelivr, checked against a known SHA-256.
  Nothing can send a PDF anywhere.
- **Counts totals, not people** - when a job finishes the site records one anonymous event on its own
  domain: how it ended, the size rounded to a megabyte, the page count rounded up to ten, how many
  languages were used, whether you tried pages first, and whether it came from "Convert again". For a
  finished file it also says on roughly what share of the pages put through OCR no text was found, and
  what share of the pages with text found read with low confidence - each only as none, under a tenth,
  under half, half or more, or nothing to measure. If a link on our own PolyChat brought you here, it adds the
  word "polychat". No file names, contents, text, cookies or IDs, and nothing stored on your device. It's
  skipped if your browser sends Global Privacy Control. See [ADR 13](docs/adr/0013-anonymous-usage-counter.md).
- **Same quality as desktop OCR** - it does what `ocrmypdf --redo-ocr --oversample 300` does, with the
  same Tesseract engine and models ([measured](BENCHMARK.md)).
- **Crooked scans read straight** - a tilted page (benchmarked up to 3 degrees, tested up to 15) is read
  from a straightened copy, and its text layer is turned back to sit exactly on the tilted words. The page
  itself stays as scanned (`ocrmypdf --redo-ocr` can't deskew without rewriting the page image).
- **123 languages** - 25 widely used ones are hosted on the site; any other `tessdata_fast` language is
  downloaded once on first use, fingerprint-checked and cached. Mix up to 4 per document. Japanese and
  Traditional Chinese also read vertical columns (their vertical models load with them, hosted too).
- **Big files** - tested on a 1,244-page, 116 MB scanned journal.
- **Try pages first** - a dropped file waits for you to type the pages to try, as in a print dialog
  (`3-5, 71-75`). Each tried page is then shown as scanned beside its searchable version, where you can
  select, copy and find the text, with its confidence - and you can download them as a small searchable
  PDF to test in your own reader - before committing to the whole file.
- **Batch** - drop several PDFs at once and convert them all; each gets a searchable PDF and a `.txt`
  with the text. Once two are done, download everything as one ZIP - or, in Chrome and Edge, save it all
  into a folder (files already there are never overwritten).
- **Photos and images too** - drop JPG, PNG or WebP images, one or many, and get a searchable PDF and a
  `.txt` as for a PDF. Images added together become one PDF, a page each in the order of their names, so
  phone photos of a document come out as one file. Each page keeps the image's own pixels (a JPEG is not
  compressed again), turned the right way up as the phone recorded it, and is sized from the resolution
  the image records, else as a 300 dpi scan. What the camera recorded about the photo, such as where it
  was taken, is left out of the PDF. See [ADR 50](docs/adr/0050-image-input.md).
- **Password-protected PDFs** - a PDF that needs a password to open, such as a bank statement or a
  salary slip, asks for it in its card. The password opens the file in your browser tab and is never
  saved or sent; the searchable PDF needs the same password (its `.txt` doesn't). Progress isn't saved
  for such a file, so keep the tab open until it's done. See [ADR 53](docs/adr/0053-password-files.md).
- **A summary for every file** - size before and after, pages read, kept, blank and not read, time per page,
  words found, and a confidence chart with one bar per page: pick a bar to see the page's first words and
  open it beside the original. One button copies all the text.
- **Lean output** - files usually come out smaller than they went in (a 116 MB journal became 107.5 MB),
  and pages that already have real text are kept exactly as they are.
- **Survives a closed tab** - every finished page is saved in your browser (except for a file with a
  password); drop the same file again and it continues where it stopped. Next visit, the page reminds you which files stopped part-way, with a
  button to forget each (their names are kept on your device only).
- **Tells you where to look** - average OCR confidence per file, and which pages read with low confidence
  or came out without text though they aren't blank: click one (or "Check 3 pages") to see it beside the
  original, as you can for tried pages.
- **Ready when you are** - the page itself is about 34 KB. The OCR engine and your languages (about 4 MB
  the first time, cached after) load quietly while you read, unless your browser is saving data; a
  first file that arrives sooner shows the download's progress.
- **Works offline** - after the first visit it converts with no connection (the site stores about 4 MB
  more for that, unless your browser is saving data); installed from Chrome or Edge, it can open PDFs
  and images straight from your file manager.
- **Static site** - plain HTML/JS plus one tiny counter function; nothing to maintain on a server.

## How it works

For each page:

1. **Render** the page with [PDF.js](https://github.com/mozilla/pdf.js) (including JPEG 2000 and
   JBIG2 scans, via its WebAssembly decoders): a scan at its own resolution, pixel for pixel (doubled
   below 150 dpi), anything else at 300 dpi.
2. **Recognise** it with [Tesseract.js](https://github.com/naptha/tesseract.js) - Tesseract's LSTM
   engine compiled to WebAssembly, running in several Web Workers in parallel. If the text is tilted
   (0.3 degrees or more), Tesseract reads a straightened copy of the image. Tilts too steep for
   Tesseract to notice are measured from the page's pixels instead. A page that reads as empty though
   it has writing on it is read once more for faint ink, and a page whose text runs sideways or upside
   down, even a few words, is read turned.
3. **Get Tesseract's own text-only PDF layer** for the page (the same renderer the Tesseract CLI uses),
   so word positions, spacing and line order match what desktop tools produce.
4. **Strip the old invisible text** (text render mode 3) from the original page's content streams,
   including inside Form XObjects. Visible content is left alone.
5. **Overlay the new layer** with [pdf-lib](https://github.com/Hopding/pdf-lib), handling crop boxes,
   rotated pages (90/180/270) and tilted pages (the layer is turned back by the measured tilt).

The pipeline lives in [`packages/core`](packages/core/src/pipeline.ts) (no UI, reusable); the website is
[`apps/web`](apps/web). Recognition and assembly are separate phases, so results can be stored and resumed.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design, invariants and scaling plan.

### Accuracy

Measured on a public benchmark of 501 scanned pages with known correct text: synthetic categories
(noise, low resolution, skew, small print, columns, rotation, phone-photo lighting, 1-bit black and
white, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic, Simplified Chinese) plus real scans
with human-validated transcriptions: an 1827 book, typewritten reports and typed letters. Character
error rate, lower is better:

|                                        | ClearScan                     | Native `tesseract` CLI, same images and models |
| -------------------------------------- | ----------------------------- | ---------------------------------------------- |
| Typical 200 dpi office scan            | 0.04%                         | 0.53%                                          |
| Crooked scan (up to 3 degrees)         | 0.03%                         | 11.78% (the CLI doesn't deskew)                |
| Phone-photo lighting (simulated)       | 0.06%                         | 15.90%                                         |
| Real 1827 book scan                    | 0.70%                         | 0.79%                                          |
| Real typewritten reports, 1-bit scans  | 7.93%                         | 17.30%                                         |
| Real typed letters, greyscale scans    | 6.57%                         | 23.79%                                         |
| Two-column layout                      | 0.04%                         | 0.56%                                          |
| French / German / Spanish / Portuguese | 0.07% / 0.02% / 0.04% / 0.05% | 0.36% / 0.46% / 0.35% / 0.47%                  |
| Hindi / Arabic / Simplified Chinese    | 0.23% / 2.60% / 4.44%         | 1.25% / 7.00% / 4.25%                          |
| Urdu (Nastaliq script)                 | 21.90%                        | 21.69%                                         |
| All 501 pages                          | 0.63%                         | 3.18%                                          |

The text you copy out of the output PDF scores the same as the OCR itself, and pages stay
pixel-identical to the input: specks are cleaned only from the copy the OCR reads. Full results, method
and how to reproduce: [BENCHMARK.md](BENCHMARK.md). Every pull request that touches OCR is
checked against a quick set of these pages; the full benchmark runs every week.

The model is `tessdata_fast` English. The larger `tessdata_best` (int) model read the letter `O` as `0`
inside IDs much more often on real scans, so it isn't used.

### Speed

About 1-2 seconds per page depending on the computer (roughly 0.7 s/page on an 8-core Apple Silicon Mac),
so 15-40 minutes per 1,000 pages. **Keep the tab visible while it runs** - browsers heavily throttle
hidden or minimized tabs, and the page warns if that happened.

## Limitations

- Benchmarked in English, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic and Simplified
  Chinese; the last four on synthetic pages only, not yet on real scans. Urdu in Nastaliq, the style most
  printed Urdu uses, reads poorly: about one character in five is wrong. Other scripts work but aren't
  measured yet.
- Poor real scans still lose text: on old typewritten reports saved in black and white about one
  character in thirteen is wrong, and on typed letters one in fifteen, partly signatures, stamps and
  handwriting read as text.
- Tilted scans are benchmarked up to 3 degrees and tested up to 15. From about 20 degrees, text pushed
  into the page's corners by the tilt can be missed.
- A page of a few words scanned upside down is usually read turned, not always: about one in twenty
  comes out as junk.
- Faint print is read down to about a tenth darker than its paper, and only on a page that read as
  next to nothing the first time. A page of fainter print comes out without text and is listed as worth
  checking; so are a few pages that only have a picture on them, or the other side showing through.
- PDFs that need a password convert once it's typed in, whatever their owner restricts. PDFs that open
  without one but restrict what can be done with them (an owner password) convert and keep their
  protection, unless their owner forbids changes or copying text.
- HEIC (the iPhone camera's default) and TIFF images aren't read, as most browsers can't decode them: save
  or share them as JPG or PNG first. Images added together always become one PDF; add them one at a time
  for a PDF each.
- Phones will struggle with large files; use a laptop or desktop.

## Run locally

Needs Node 22+ and [pnpm](https://pnpm.io):

```bash
pnpm install
pnpm dev
```

Then open http://localhost:5173. See [CONTRIBUTING.md](CONTRIBUTING.md) for tests and how the code is organised.

## Deploy

It's a static site plus one optional function. `pnpm build` writes the site to `apps/web/dist`; host that
folder anywhere. Without the function the site works the same; it just doesn't count usage.

**Cloudflare Pages (Git integration):** build command `pnpm build`, root directory the repository root.
Each build reads [`wrangler.toml`](wrangler.toml) (build output directory, the Analytics Engine binding for
the usage counter) and deploys [`functions/`](functions) alongside the site. `apps/web/public/_headers` sets
the security headers and a one-year cache for the content-hashed `/assets/` and version-pinned `/lib/` files.

**Cloudflare Pages (manual),** from the repository root (`wrangler.toml` supplies the project and folder):

```bash
pnpm build
npx wrangler pages deploy --branch main
```

## Libraries and models

Libraries come from npm at exact versions; the build copies the files they load at runtime (workers,
WebAssembly, pdf.js data) into versioned folders such as `/lib/pdfjs-dist@6.5.438/`, so upgrading a
library changes its URL and the one-year browser cache stays safe. OCR models come from a pinned
[tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) commit and are checked against SHA-256
hashes in `packages/core/src/langs/manifest.json`. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Credits

Built on [Tesseract](https://github.com/tesseract-ocr/tesseract),
[Tesseract.js](https://github.com/naptha/tesseract.js), [PDF.js](https://github.com/mozilla/pdf.js) and
[pdf-lib](https://github.com/Hopding/pdf-lib).

## License

[MIT](LICENSE). Bundled third-party components keep their own licenses - see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
