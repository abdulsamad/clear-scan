# 35. PDFs protected only by an owner password convert, and stay protected

Date: 2026-12-01 - Status: accepted

## Context

Any file with an /Encrypt dictionary was refused ("password-protected or encrypted"). Most protected
PDFs, though, have an empty user password: every viewer opens them without asking, and the owner
password only restricts printing, copying or changing. pdf-lib can't decrypt, so they couldn't be read.

## Decision

Such files are opened with the empty user password, edited decrypted, and saved encrypted again in a
way that keeps their protection exactly: the same file key, /Encrypt dictionary and file ID, so the
owner password and permissions stay. No dependency: `packages/core/src/encryption.ts` implements PDF's
standard security handler (ISO 32000-2, 7.6.4: RC4 and AES-128/256, revisions 2 to 6, key derivation
algorithms 2, 2.A and 2.B), with MD5 and RC4 in `crypto.ts` and AES and SHA-2 from Web Crypto.

- **Opening** (`loadEditable`, `xref.ts`): pdf-lib reads object streams as it meets them, before it
  knows the file is encrypted. A file whose bytes contain `/Encrypt` is parsed once with object streams
  set aside; if the trailer has /Encrypt, the key is derived and the file is parsed again, each object
  stream decrypted before its objects are read, and every other string and stream decrypted
  (`decryptObjects`). The /Encrypt dictionary, cross-reference streams, an unencrypted metadata stream
  and a signature's /Contents are left as they are. Duplicate objects are not resolved through the xref
  for these files (ADR 19): the xref reader can't decrypt object streams. As pdf-lib does, the copy of
  an object read last is kept, and it is decrypted unless it came out of an object stream (an update can
  write an object stream's object again on its own). In the second parse a stream's /Length that is a
  reference is given from the first: without it pdf-lib looks for `endstream` and can take encrypted
  data that ends in a CR for the CR of a CRLF, losing the last byte (an AES stream's last block).
- **Refused**, with plain messages (`OcrError` `encrypted`): files that need a user password, files
  whose owner forbids changing the document (permission bit 4) or copying its text (bit 5; the `.txt`
  output is a copy of the text), and anything but the standard handler as above (crypt filters on single
  streams, other security handlers). Files that need a password ([ADR 53](0053-password-files.md),
  2026-12-10): now asked for in their card and opened with it, whatever their owner's restrictions.
- **Saving** (`saveDocument`, `compact.ts`): every indirect object's strings and streams are encrypted as
  copies, each with its own object key, and the document is saved without object streams: its strings
  are encrypted one by one, and an object stream would encrypt them again. "Try a few pages" builds its
  sample with the same /Encrypt and ID, so the sample result is protected too.

## Consequences

- Owner-password files convert; the output opens in any viewer exactly as the input did, with the same
  permissions (checked with pdf.js, and with qpdf's `--check` and `--decrypt`).
- Their output is saved without object streams, so it is larger than other files' (ADR 24).
- Files that need a password, or whose owner forbids changes or copying, are still refused, now with a
  message that says which.
- Test fixtures: small synthetic PDFs encrypted by qpdf, the reference implementation
  (`packages/core/test/fixtures/encrypted/make.ts`; CI has no qpdf, so the files are committed). Tests:
  `crypto.test.ts`, `encryption.test.ts`, `pipeline.test.ts`, `e2e/ocr.spec.ts`, `e2e/preview.spec.ts`.
