# 82. A PDF opened with its password can be saved without it

Date: 2027-01-02 - Status: accepted

## Context

A file that needs a password is opened with the one typed, and its output was always protected with the same
one (ADR 53). People who have the password may want it gone, for a statement to file away or to send to an
accountant. Many such files already have real text and need no OCR, so converting them gives them nothing.

## Decision

- **Two moments, each with one button** (`apps/web/src/unprotect.ts`). Once the password has opened the file,
  "Download without password" saves it as it is, with no conversion, as `name-no-password.pdf`. Once it is
  converted, "Remove the password" takes it off the searchable PDF: the download, the ZIP, the folder save and the
  comparison's Export all use the new one from then on. Nothing has to be decided before converting.
- **Under the card's main buttons**, apart from them: most people come to convert, and what this says later
  never moves the button they are about to press.
- **The password must be known.** Nothing is guessed. Either password works, as for opening (ADR 53).
- **A file anyone can open keeps its protection** (`dropPassword`, `encryption.ts`), and one whose owner
  forbids changes or copying is still refused (ADR 35). Only a file opened with a typed password loses it.
- **The owner's restrictions go with it.** They are part of the same /Encrypt dictionary, and mean nothing
  without it. The person who has the password decides, as in ADR 53.
- **Said before the button, and linked to it for screen readers:** anyone who has the file can open, print, copy
  and change it. A digitally signed file (`isSigned`: a dictionary with a /ByteRange) also says that a new copy
  won't have a valid signature. That is true of every conversion; here it is said because statements, which often
  have a password, may be signed.
- **Attachments encrypted apart are never lost.** A file can encrypt its attached files another way than the
  rest (/EFF). ClearScan doesn't decrypt those, and without the /Encrypt dictionary nothing could read them
  again, so `removePassword` refuses such a file and says why. It still converts, with its password kept.
- **How:** the document is already decrypted in memory (ADR 35). `dropPassword` forgets its encryption and its
  /Encrypt dictionary, so `saveCompact` writes it as any other file, with object streams.
- **One at a time.** Each holds the file twice, so they take turns, and a conversion started meanwhile waits for
  them as it does for a closing preview. A download asked for is still delivered if its card starts converting.
- **Still private.** The password and the file stay in the tab, nothing is saved for resume (ADR 53), and a
  download without a conversion sends no usage event (ADR 13 counts conversions).

## Alternatives

- **Removing the password by default:** a file would lose its protection without its owner noticing.
- **A checkbox before converting:** it asks everyone for a decision before the main action, and forgetting it
  meant converting the whole file again.
- **Removing restrictions from files anyone can open:** not asked for, and against ADR 35.

## Consequences

- The new file is written again by pdf-lib, not copied byte for byte: its pages are the same, a signature is not
  valid any more.
- pdf-lib keeps the last copy of an object a file defines twice, and for an encrypted file that isn't checked
  against its index (ADR 35). A file with a stray copy out of order can then come out looking different. Refusing
  every file with a repeated object would refuse ordinary updated PDFs, so this is a known limit.
- Tests: `encryption.test.ts` (every revision, either password, accents, restrictions, signatures),
  attachments (`fixtures/encrypted/variants.ts`), `pipeline.test.ts`, `e2e/preview.spec.ts`, `e2e/ocr.spec.ts`.
