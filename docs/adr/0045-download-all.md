# 45. Download all as a ZIP, and save all to a folder

Date: 2026-12-06 - Status: accepted

## Context

Each finished card has two links, "Searchable PDF" and "Text file". A batch of 20 files is 40 clicks,
and each click is a browser download that may ask where to save. Batches are what "Convert all files"
(ADR 14, 41) invites.

## Decision

- **A bar above the first finished card** (an item of the list, like "Convert all files", and moved the
  same way) appears while two or more files are finished. It offers:
  - "Download all 3 files (ZIP)": one `searchable-pdfs.zip` with each file's `-ocr.pdf` and `-ocr.txt`.
  - "Save all to a folder", only where `showDirectoryPicker` exists (Chrome, Edge): writes the same
    files into a folder the visitor picks.
    The counts follow as files finish. The bar keeps keyboard focus if it moves, and a second click
    while one is running is ignored (the buttons stay focusable, so focus is never lost). Progress,
    results and errors are said in a `role="status"` line in the bar.
- **The outputs are kept on the job**, as the two Blobs with their names and the resume key. The links,
  the ZIP, the folder save and the comparison (ADR 44) all use these Blobs: the PDF's bytes exist once.
- **fflate, not a hand-written ZIP** (the maintainer's choice). It is small, has no dependencies and
  streams. It is loaded by dynamic import when a ZIP is made, so neither the page nor a folder save
  pays for it. PDFs go in with `ZipPassThrough`: they are compressed already, so deflating them costs
  time and gains almost nothing. Text goes in with `ZipDeflate` at level 6. Each Blob is read as a
  stream and its chunks pushed through; the output is gathered into Blob parts every 8 MB, so no file
  and no ZIP sits in memory as one buffer. The work yields to the page (a message, not a timer, which
  a hidden tab throttles) so the page stays responsive, and shows "Making ZIP - 40%".
- **No ZIP64.** fflate does not write it, so a ZIP past 65,535 files or 4 GiB would be corrupt. The
  limit is checked before starting, with a margin for headers (64 MiB below 4 GiB), and the visitor is
  told to save to a folder or download the files one by one. Folder saving has no such limit.
- **Names are unique.** Two inputs both named `scan.pdf` become `scan-ocr.pdf` and
  `scan (2)-ocr.pdf` (and the same for `.txt`), compared without regard to case. A number skips every
  name in the batch, wherever it comes, so an input already named `scan (2).pdf` keeps its name.
  Characters that systems disagree on (`/ \ : * ? " < > |`, controls) become `_`.
- **Folder names are what Chromium accepts.** `getFileHandle` refuses more than a ZIP does, with a
  TypeError that would end the save at that file: names in a folder also lose invisible format
  characters (the zero-width non-joiner common in Persian names, direction marks) and a leading
  space, and `~` and the C1 controls become `_`.
- **A folder is never overwritten.** For each file the folder is asked without `create` whether
  `<stem>-ocr.pdf` or `<stem>-ocr.txt` exists; if so the next free number is used for both ("scan
  (2)-ocr.pdf"), so a file's two outputs always carry the same number, and never a number a later
  file of the batch is named with. Files are written with `createWritable()` fed by `blob.stream()`:
  a failed copy leaves no half-written file, and the empty file its handle made is removed (nothing
  was there before it). A closed picker does nothing. If a file can't be written (permission, disk),
  the save stops there and says which file; those already written stay.
- **The picker opens from the click itself**, before `save.ts` loads: it needs the click's user
  activation, which loading a module could outlast. The tab asks before closing while a ZIP is made or
  a folder save writes.
- **Saved means forgotten.** After a ZIP is handed to the browser, or a file is fully written to the
  folder, its saved per-page results (resume, ADR 4) are forgotten, as when its single PDF link is
  clicked. (A ZIP counts as saved when the download starts; a browser that then fails to save it is
  not detectable from the page.)
- **The File System Access API is declared locally** (a few interfaces in `save.ts`): it is not in
  TypeScript's DOM types.

## Consequences

- One click replaces a batch's clicks in every browser, and a folder removes even the save dialog in
  Chrome and Edge. Firefox and Safari have the ZIP.
- A ZIP holds a second copy of the batch's PDFs (as Blob parts, which browsers back with disk when
  large), beside the Blobs the page already keeps. A folder save streams and adds nothing.
- Batches past 4 GiB can't be zipped. Rare, and the message names the way out.
- A new dependency, `fflate`, joins `THIRD_PARTY_NOTICES.md` (it ships in the build as a lazily loaded
  chunk of about 11 KB).
- The bar, like "Convert all files", is inserted above cards already on screen. Browsers with scroll
  anchoring (Chromium, Firefox) keep what the visitor was looking at in place.
