# 53. PDFs that need a password open with one typed into their card

Date: 2026-12-10 - Status: accepted; the password can be left out of the output since
[ADR 82](0082-remove-password.md)

## Context

Files that need a password to open were refused: "password-protected or encrypted, remove the
protection". Statements, salary slips and similar documents are often sent as such files, and removing
the protection meant another tool, often one that uploads the file. ADR 35 already decrypts protected
files and saves the output encrypted again with the same key; it only lacked the password.

Many of these files are made by software and already have real text, which ClearScan keeps as it is
(ADR 12): for those the output reads the same as the input. The ones this helps are scans protected with
a password, and files that mix scanned and digital pages.

## Decision

- **Asked for in the card.** A file that needs a password says "Needs a password", shows a lock for its
  icon, and asks in place of its buttons: a password field (with Show), Open beside it, and "Stays in
  this tab. Never saved or sent." under it (`apps/web/src/unlock.ts`). The field and Open are named for
  the file, for screen readers. A field of its own in each card, not a dialog: several such files stay
  apart and nothing blocks the page.
- **When it asks.** The need shows when the file is first opened: when it is added (the first file's
  pages open at once), when its pages are asked for, or when converting reaches it, which then goes on
  to the next file. That file isn't counted as failed, and once the queue empties the tab's title says
  "Needs a password". The card joins the ready files ("Convert all") only once its password has opened
  it, so nothing moves under the field while the password is checked. Open stays focusable while it
  does (`aria-disabled`), and its label doesn't change.
- **A wrong password** is said under the field, in red, where the line about privacy was: "That password
  doesn't open this PDF. Check it and try again." What was typed stays, selected, and the field takes
  focus unless focus has moved elsewhere. Another file's pages opening meanwhile sends the card back to
  asking, with what was typed still in the field.
- **Opening** (`encryption.ts`). The empty password first, as the user password only (as pdf.js tries
  it); then the typed password as the user password, then as the owner password (algorithm 7 up to
  revision 4, algorithm 2.A after), for revisions 2 to 6. Up to revision 4 its bytes are each
  character's low byte (as pdf.js reads it), then its PDFDocEncoding (as the standard has it, and qpdf
  and Acrobat write it; they differ for the euro sign, curly quotes, dashes and letters such as Ł), and
  pdf.js is given the bytes that opened the file. From revision 5 they are UTF-8, for revision 6 after
  pdf.js's SASLprep and then as typed if that changed it, and pdf.js is given the password as typed.
  `openForRendering` takes what pdf.js is given from the document's encryption, so both copies of the
  file open with the same password. /U is checked as pdf.js checks it: whole for revision 2, its first
  16 bytes after.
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
  in the unfinished list (ADR 47). While its pages are read, the card says "Progress isn't saved for
  files with a password." and to keep the tab open, instead of "Progress is saved".
- **The text file has no password.** It is offered as for any file; a line just above the downloads says
  "The searchable PDF opens with the same password. The text file has none."
- **Cancel wins.** A conversion cancelled while the file was being opened ends "Cancelled", even if the
  file then reports that it needs a password (pdf-lib's parse can't be interrupted).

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
- Browsers may offer to save the password in their own password manager when the form goes away
  (`autocomplete="off"` doesn't stop that for password fields). ClearScan itself keeps nothing; not
  checked by hand in each browser yet.
- Test fixtures: `user-*` files made by qpdf (`packages/core/test/fixtures/encrypted/make.ts`), one per
  revision, a print-only one, accented passwords and one PDFDocEncoding places apart from Latin-1. Tests: `encryption.test.ts`, `pipeline.test.ts`,
  `e2e/preview.spec.ts`, `e2e/ocr.spec.ts`.
