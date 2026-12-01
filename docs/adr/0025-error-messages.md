# 25. Error messages: only what core wrote for people is shown

Date: 2026-11-30 - Status: accepted

## Context

A failed file's card showed `error.message` of whatever was thrown. For files that failed inside a
library that meant messages like "Expected instance of t, but got instance of undefined", "`index` must be
at least 0 and at most 1, but was actually 2", "Maximum call stack size exceeded", "File could not be
read! Code=0", or a parser's offsets ("Could not read this PDF: Failed to parse PDF document (line:92
col:564 offset=40006) ..."). None of them tells the person what happened or what to do. The "Try pages"
result did the same.

After any failure the card also kept the line shown during recognition, "Progress is saved: if this tab
closes, drop the same file again to continue", although dropping the same file again fails the same way.

## Decision

- **`OcrError` marks a message written for people** (`packages/core/src/open.ts`). Its `message` is plain
  English that says what happened and what the person can do, and the web app shows it as is. The
  underlying error goes in `cause`, for the console. Codes: `encrypted`, `unreadable` (the file itself:
  damaged, no pages, a part that can't be processed), `engine` (downloading or starting the OCR engine).
- **Every other error is internal.** The web app logs it to the console and shows its own general message
  for what the person was doing (`apps/web/src/errors.ts`: `userMessage(error, fallback)`): converting
  ("Something went wrong while converting this file. Try again. If it keeps failing, open it in a PDF
  reader, save a new copy from there and try that.") or trying pages ("Couldn't try these pages. ...").
  Previewing already had its own ("Couldn't show this file's pages, but it can still be converted.").
  The conversion message first said "Couldn't convert this file. It may be damaged or use something
  that isn't supported yet. ...". It was changed on 2026-12-01 because it blamed the file, although
  the cause is as often a bug or a passing one (memory, a stopped worker), and saved pages make a
  second try cheap.
- Core's own `OcrError` messages no longer embed a library's message: an unreadable file says "This PDF
  can't be read: the file is damaged or isn't really a PDF. If it opens in a PDF reader, save a new copy
  from there and try that." Engine download failures (offline, HTTP errors, a model failing its check)
  become one `engine` error: "Couldn't download the OCR engine. Check your internet connection, then try
  again."
- **The resume hint belongs to work in progress.** A card that finishes, fails or is cancelled drops it.
  After a cancel with pages already read it says "Progress is saved: drop the same file again to
  continue." After a failure it does not add that hint: only the general message (above) suggests
  trying again, since a file with a known problem fails the same way.
  Progress reported after a job was cancelled or failed (a page that was still finishing) is ignored,
  so it can't write over the card's final state.

So a new failure that people should understand is thrown as `new OcrError(message, code)` in core. A
plain `Error` is never shown, however readable its message.

The card shows the message as its status line; there is no "details" disclosure, since the UI has no
such pattern for errors and the details mean nothing to most people. They are in the console.

Rejected: showing `error.message` unless it "looks internal" (a deny list of patterns). Library messages
are unbounded and change between versions; an allow list by type cannot leak them.

## Consequences

- A library's message can never reach a card, whatever version of pdf-lib, pdf.js or Tesseract.js is in
  use. The cost is that a readable plain `Error` from core is hidden too, until it becomes an `OcrError`.
- The general conversion message is deliberately vague: it covers bugs, passing failures and files
  ClearScan can't handle. Specific cases get their own `OcrError` as they are understood.
- Tests: `apps/web/test/errors.test.ts` (which errors are shown), `packages/core/test/errors.test.ts`
  (core's messages and causes), `e2e/preview.spec.ts` (a damaged file's card).
