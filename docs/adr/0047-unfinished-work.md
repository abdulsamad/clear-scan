# 47. Remind visitors of unfinished work, and keep file names on the device for it

Date: 2026-12-06 - Status: accepted

## Context

Every finished page is saved in IndexedDB (ADR 4), so a job that stopped - a closed tab, a crash, a
Cancel - continues where it stopped when the same file is dropped again. But nobody was told. The saved
pages were deleted after 7 days, or when the Searchable PDF link was clicked, and until then the only
way to learn that a file was half done was to happen to drop it again. A visitor who closed a tab on
a 1,200-page file had no sign, a week later, that 340 pages were still there to build on.

What was stored could not say which file it belonged to: a job record held a hash (the job key) and a
time. Saying "report.pdf stopped at page 340" needs the name, and the page count to say "of 1,200".

## Decision

- **What is stored now, on this device only.** A job record in the `jobs` store gains optional `name`
  (the file's name), `pages` (its page count), `languages` (the codes it was read in), `force` (whether
  pages with real text were read again) and `v` (the `PIPELINE_VERSION` it was saved under), written
  with each saved page. Records saved before have none of them and keep resuming as before. The names
  live in the same IndexedDB database as the page results, are never sent anywhere (invariant 1 stands:
  no network call carries them, and the usage event of ADR 13 is unchanged), and go with the record:
  when it is forgotten, on download, or after 7 days. Until now only hashes were stored; this is the
  first thing in the database that says what a file was called, and the reason is the list below.
- **No new object store, index or version.** The new fields are plain values on existing records, so the
  database stays at version 1 and a visitor's saved work survives the update. `PIPELINE_VERSION` is not
  bumped either: no page result changes, and the job key is the same, so earlier saved pages still
  resume.
- **`unfinishedJobs()`** in `store.ts` returns, for every job with saved pages, its key, name, pages
  saved (counted with `IDBObjectStore.count`, not by loading the pages), page count, languages and
  `force`, newest first. Only records saved under the current `PIPELINE_VERSION` are listed: the version
  is part of the job key, so work saved under another one can never resume, and listing it would
  promise what dropping the file can't do. Records are written by whichever version of the site was
  open, so only fields of the expected shape are passed on. Expired records are purged first, as when a
  job opens the store. Any failure (no IndexedDB, blocked, a full disk) returns an empty list: like
  resume itself, it is best effort and never breaks a page or a job.
- **A light entry point, `@clearscan/core/resume`,** re-exports `unfinishedJobs` and `forgetJob`.
  `store.ts` imports only types, so the entry never pulls in pdf.js, pdf-lib or Tesseract.js: it builds
  to a chunk of about 3 KB (with the part of `store.ts` it shares with the pipeline). The page imports
  it dynamically at idle after load (`whenIdle`, next to the preload) and keeps `import type` as its only
  static link to core, so the 900 KB pipeline still waits for the first file. It is read even when the
  preload is skipped to save data: it is local, tiny and costs nothing on the network.
- **"Unfinished from earlier"**, a quiet section between the facts and the files, appears only when there
  is something to show: one sentence ("Drop the same file again to continue where it stopped.") and a row
  per file, "report.pdf - 340 of 1,200 pages read" (or "all 1,200 pages read", or "340 pages read" when
  the total isn't known), with a Forget button that deletes its saved pages. When it was read in other
  languages than the ones chosen now, the row says so and which to switch to, as the same file in other
  languages starts over (the models are part of the job key).
- **When rows refresh.** At idle after load; after every job ends (done, cancelled or failed), because a
  cancel leaves pages saved; after the Searchable PDF link is clicked, which forgets the job; and
  when the languages change, as the wording depends on them. A file converting now has its row hidden
  while it runs (its saved pages are about to change); a job finished on this page has no row until the
  next visit, while its finished card with the download is right there and its pages are only kept for
  the download. If the visitor closes the tab before downloading, the next visit lists it as "all N
  pages read", and dropping the file again gives the PDF back without reading anything.
- **Forget** removes the row at once and deletes the saved pages in the background; focus goes to the
  next row's button, the previous one's, or the file picker.

## Alongside: three smaller fixes in the same change

- **Progress in the tab title.** Visitors are told to keep the tab visible, so they glance at the tab
  strip. While files convert the title reads `Starting`, `42%` (pages read, rounded down and never above
  99, so it never says 100 early) or `Saving`, then `file 2 of 5` when the run has more than one file,
  then the product's name. When the queue empties it says `Done`, or `Finished with errors` if any file
  failed (one failure is worth a glance back), or goes straight back to the page's title when every file
  was cancelled. That result stays until the visitor is back: a pointer or key press in the page, or the
  tab becoming visible, never in the middle of a run. The text comes from pure helpers in `tabtitle.ts`.
- **A likely wrong language.** When half or more of the pages read are flagged low confidence
  (`languageMayBeWrong`), a try and a finished card say "If the text isn't in English, change the
  language" and offer "Change language". Once the chosen languages differ from those the file was read
  in, a finished card also offers "Convert again in Greek", which adds the same file as a new card that
  opens for review like any added file (ADR 41); the finished card and its downloads stay. The rule is
  deliberately crude: a poor scan in the right language triggers it too, which is why the wording is
  conditional.
- **Cancel all** appears while two or more files are converting or queued (files waiting for review are
  not counted), placed like "Convert all files" (ADR 41) just above the topmost of them. It cancels each
  as its own Cancel button would, so their saved pages stay for resume, and keeps keyboard focus on the
  first card it cancelled.

## Consequences

- A file's name now sits in the browser's IndexedDB for up to 7 days after its last saved page (like the
  page text it already held, which is far more revealing). A visitor on a shared computer can forget it
  from the list; clearing site data removes everything. Nothing about this is visible to the site's
  operator.
- Reading the list at idle must not leave a trace for a visitor who has never converted anything, so it
  opens the `ocr-jobs` database only if it exists: for a new one, the creation is aborted in
  `onupgradeneeded`, which leaves no database behind (`e2e/preview.spec.ts` asserts that a try never
  creates it).
- The section pushes the files below it down when it appears or grows. It is read at idle, normally before
  anyone has dropped a file, and the list is below the fold on most windows.
- Names are stored as the browser reports them. A very long name wraps in the row instead of widening it.
- `pagesSaved` counts pages kept as they were (born-digital) as read, as they are saved like any other, so
  "all N pages read" also means a file that was only checked, not only OCR'd.
- Jobs saved before this change carry no version, so they are not listed (whether they can still resume
  is unknown); dropping the file still resumes them where it can, and from then on they are listed.
- The job key also holds the language models' hashes. When the pinned models change (ADR 11) without a
  `PIPELINE_VERSION` bump, earlier rows are still listed but start over when the file is dropped; such an
  upgrade should bump the version too.
- A row says what to change when the file was read with other settings than the ones chosen now: the
  languages ("switch to French") and "Re-read pages that already have real text" ("turn it on"), the two
  settings in the job key a visitor controls.
- A file that failed after pages were saved is listed too: its pages are real and dropping it again
  reuses them, though the step that failed may fail again.
