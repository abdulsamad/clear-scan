# 82. A PDF opened with its password can be saved without it

Date: 2027-01-02 - Status: accepted

## Context

A file that needs a password is opened with the one typed, and its output was always protected with the same
one (ADR 53). People who have the password may want it gone, for a statement to file away or to send to an
accountant. Many such files already have real text and need no OCR, so converting them gives them nothing.

## Decision

- **Two ways, on the card, once the password has opened the file** (`apps/web/src/unprotect.ts`):
  "Download without password" saves the file as it is, with no conversion, as `name-no-password.pdf`. "Make the
  searchable PDF without a password too", off by default, does the same to the output of a conversion. The
  choice is the card's own: it is not remembered, and "Convert all" follows each card's.
- **The password must be known.** Nothing is guessed. Either password works, as for opening (ADR 53).
- **A file anyone can open keeps its protection** (`dropPassword`, `encryption.ts`), and one whose owner
  forbids changes or copying is still refused (ADR 35). Only a file opened with a typed password loses it.
- **The owner's restrictions go with it.** They are part of the same /Encrypt dictionary, and mean nothing
  without it. The person who has the password decides, as in ADR 53.
- **Said before it happens:** "Without a password, anyone who has the file can open it." A digitally signed
  file (`isSigned`: a dictionary with a /ByteRange) also says that a new copy won't have a valid signature. That
  is true of every conversion; here it is said because statements, which often have a password, may be signed.
- **How:** the document is already decrypted in memory (ADR 35). `dropPassword` forgets its encryption and its
  /Encrypt dictionary, so `saveCompact` writes it as any other file, with object streams.
- **Still private.** The password and the file stay in the tab, nothing is saved for resume (ADR 53), and a
  download without a conversion sends no usage event (ADR 13 counts conversions).

## Alternatives

- **Removing the password by default:** a file would lose its protection without its owner noticing.
- **Only the choice before converting:** files that need no OCR would wait for a conversion that changes nothing.
- **Removing restrictions from files anyone can open:** not asked for, and against ADR 35.

## Consequences

- The new file is written again by pdf-lib, not copied byte for byte: its pages are the same, a signature is not
  valid any more.
- Tests: `encryption.test.ts` (every revision, either password, accents, restrictions, signatures),
  `pipeline.test.ts`, `e2e/preview.spec.ts`, `e2e/ocr.spec.ts`.
