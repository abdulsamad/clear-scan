# 24. Save the output with object streams

Date: 2026-11-30 - Status: accepted

## Context

A 200-page born-digital PDF (214 KB, written with object streams) came out of ClearScan at 426 KB, twice
its size, although every page was kept as is. The output was saved with `useObjectStreams: false`, so
pdf-lib wrote every small dictionary (pages, fonts, annotations) as plain text and a plain
cross-reference table, where most PDFs written since PDF 1.5 pack them into compressed object streams
and a cross-reference stream. Scans hardly notice (their bytes are in image streams, which are never
packed), so ADR 12's measurements did not show it; born-digital files, which are mostly small
dictionaries, double.

The option came with the first commit and was copied into the memory spike (ADR 8) and the sample PDF
(ADR 14). No commit, comment or ADR gives a reason for it, so we measured the usual candidates: speed,
memory and whether readers accept the result.

## Decision

The output is saved with object streams (`saveCompact` in `packages/core/src/compact.ts`), whether or not
the input used them, except for a file that declares PDF/A-1.

**PDF/A-1 keeps a plain cross-reference table.** ISO 19005-1 forbids object streams and cross-reference
streams, and scanners often write PDF/A-1b, which the old setting happened to keep. `declaresPdfA1` reads
the catalog's `/Metadata` XMP for `part` = 1 in the PDF/A identification namespace
(`http://www.aiim.org/pdfa/ns/id/`), as an attribute or an element, under whatever prefix it is bound to
(usually `pdfaid`). Such a file is saved exactly as before this decision. PDF/A-2 and PDF/A-3 allow object
streams, so they get them like any other file. This only keeps the file structure the standard requires;
ClearScan does not check or promise PDF/A conformance of the rest of its output.

The sample PDF made for "Try pages" (`sample.ts`) stays without them: it never leaves the pipeline, so
compressing it would only add work.

## Measured

Load as the pipeline does, delete unreachable objects, save (Node 24, pdf-lib 1.17.1, Apple M1; save
time is the median of several runs, peak memory the resident size of the process):

| File                                  | Input    | Without object streams | With object streams | Save time without / with | Peak memory without / with |
| ------------------------------------- | -------- | ---------------------- | ------------------- | ------------------------ | -------------------------- |
| 200-page born-digital, object streams | 214 KB   | 426 KB (+99%)          | 216 KB (+1%)        | 49 / 64 ms               | 118 / 122 MB               |
| 600 small pages, no object streams    | 483 KB   | 485 KB                 | 372 KB (-23%)       | 122 / 69 ms              | 118 / 121 MB               |
| 5,000 pages, 25,000 objects           | 1.82 MB  | 4.87 MB (+167%)        | 1.82 MB (0%)        | 1,929 / 1,191 ms         | 284 / 318 MB               |
| 14 uncompressed scans                 | 117.8 MB | 117.8 MB               | 117.8 MB            | 259 / 283 ms             | 327 / 333 MB               |
| 3-page scanned control                | 60 KB    | 60 KB                  | 60 KB (-1%)         | 2 / 6 ms                 | -                          |

Every output passes `qpdf --check`, renders pixel-identical in Ghostscript with and without object
streams, and gives pdf.js the same page count and text. The header was already `%PDF-1.7` either way.

Through the app in Chromium (output of the whole job):

| File                                        | Pages          | Before    | After          | Job time before / after |
| ------------------------------------------- | -------------- | --------- | -------------- | ----------------------- |
| 200-page born-digital, object streams       | 200 kept as is | 426 KB    | 216 KB         | 3.5 / 2.4 s             |
| 600 small pages, no object streams          | 600 OCR'd      | 1,155 KB  | 978 KB (-15%)  | 144 / 132 s             |
| 14 uncompressed scans                       | 14 OCR'd       | 117.84 MB | 117.83 MB      | 7 / 7 s                 |
| Four 3-4 page controls (f01, f02, f09, s00) | 3-4 OCR'd      | 65-67 KB  | 1 KB less each | same                    |

Recognised text, page images and `qpdf --check` results are the same before and after. Peak memory of
the whole browser is set by recognition (about 3-3.5 GB with every core busy, varying more between runs
than between versions); samples taken while saving stayed below it.

## Alternatives

- **Only when the input used them.** Files without them shrink too (the 600-page file above by 23%), and
  pdf-lib's parser does not record whether it read any, so this would mean scanning the input bytes for
  something that gains nothing.
- **Keep them off and document it.** No reason to was found: readers from the last two decades accept
  object streams, saving is about as fast (faster with many objects, as less is written), and memory
  barely moves. PDF/A-1 is the one case with a reason, and it is handled on its own.
- **Off for all PDF/A.** Parts 2 and 3 allow object streams; turning them off there would only make
  those files bigger.

## Consequences

Output is no bigger than it needs to be for born-digital and mixed files; for scans it is a few KB
smaller. A reader limited to PDF 1.4 (from before 2003) could not open the output; we know of none in use.
Saving deflates the packed objects in JavaScript (pako, inside pdf-lib), which is the extra time on small
files above.

Trade-off: a born-digital PDF/A-1 file still grows when its pages are kept as is, as all files did before
(PDF/A-1 files never had object streams to lose, so the growth is the usual few percent from re-saving,
not the doubling above). A PDF/A-1 file whose XMP cannot be read, or that claims PDF/A only in its
`/Info` dictionary, is treated as an ordinary file.
