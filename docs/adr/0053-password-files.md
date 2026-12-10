# 53. PDFs that need a password open with one typed into their card

Date: 2026-12-10 - Status: accepted

## Context

Files that need a password to open were refused: "password-protected or encrypted, remove the
protection". Statements, salary slips and similar documents are often sent as such files, and removing
the protection meant another tool, often one that uploads the file. ADR 35 already decrypts protected
files and saves the output encrypted again with the same key; it only lacked the password.

Many of these files are made by software and already have real text, which ClearScan keeps as it is
(ADR 12): for those the output reads the same as the input. The ones this helps are scans protected with
a password, and files that mix scanned and digital pages.

## Decision

- **Asked for in the card.** A file that needs a password says "Needs a password" and shows a password
  field (with Show), and Open beside it (`apps/web/src/unlock.ts`). The need shows when the file is
  first opened: when it is added (the first file's pages open at once), when its pages are asked for,
  or when converting reaches it, which then goes on to the next file. Until the password opens it, the
  card isn't among the ready files ("Convert all" skips it), and it isn't counted as failed. A wrong
  password says "That password doesn't open this PDF" and keeps the field, with what was typed selected.
  A field of its own in each card, not a dialog: several such files stay apart and nothing blocks the page.
- **Opening** (`encryption.ts`). The empty password first, as the user password only (as pdf.js tries
  it); then the typed password as the user password, then as the owner password (algorithm 7 up to
  revision 4, algorithm 2.A after), for revisions 2 to 6. Its bytes are what pdf.js makes of it: each
  character's low byte up to revision 4 (PDFDocEncoding, for typed text), UTF-8 from revision 5, and for
  revision 6 after pdf.js's SASLprep, then as typed if that changed it. pdf.js is given the same string
  (`openForRendering` takes it from the document's encryption), so both copies of the file open with
  the same password, and none that pdf.js would refuse is taken.
- **Restrictions don't stop a file opened with its password.** A file anyone can open still keeps its
  owner's restrictions (ADR 35). One that needs a password converts even if its owner forbids changes
  or copying text: such documents are sent to the person who has the password, who decides. The output
  keeps the same /Encrypt dictionary, so the same restrictions.
- **The same password out.** As in ADR 35, the output is saved with the same file key, /Encrypt
  dictionary and file ID: it opens with the same user password, and the same owner password. So do a
  try's sample and its result.
- **Where the password goes.** Only into this tab's memory: kept on the card (`Job.password` in
  `main.ts`) and passed to core for each open (`openPreview`, `ocrPdf`), dropped when the card is
  removed. It is never stored, logged or sent, and core's errors never contain it.
- **Nothing saved part-way.** `ocrPdf` never opens the page store (ADR 4) for a file opened with a
  password, whatever its caller asks: the pages' text would sit unprotected in the browser's storage, and
  in the unfinished list (ADR 47). While its pages are read, the card says to keep the tab open instead
  of "Progress is saved".
- **The text file has no password.** It is offered as for any file; the card's done line says "The PDF
  still needs its password; the text file doesn't".

## Considered

- **Still refusing restricted files once the password is given**, as ADR 35 does for files anyone can
  open: chosen against, since the person converting such a file is the one it was sent to.
- **Saving pages for resume as for other files:** their text would be readable from the browser's
  storage without the password for up to 7 days.
- **Giving pdf.js a decrypted copy** instead of the password: one more full copy of the file in memory,
  and pages drawn from bytes other than the file's own.

## Consequences

- Files that need a password convert, and the output needs the same password: checked with pdf.js, and
  with qpdf's `--check` and `--show-encryption` (each output opens with its user and its owner password,
  not without one, and keeps its permissions).
- A long file with a password can't resume: closing the tab loses the pages read.
- A file that anyone can open but whose owner forbids changes is still refused; typing its owner
  password isn't offered (rarely known to the person converting).
- Test fixtures: `user-*` files made by qpdf (`packages/core/test/fixtures/encrypted/make.ts`), one per
  revision, a print-only one and accented passwords. Tests: `encryption.test.ts`, `pipeline.test.ts`,
  `e2e/preview.spec.ts`, `e2e/ocr.spec.ts`.
