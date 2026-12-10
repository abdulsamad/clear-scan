// Makes the encrypted test PDFs in this folder (ADR 35, ADR 53). Run from the repository root:
//   node packages/core/test/fixtures/encrypted/make.ts [name ...]
// Names make only those files (AES files differ on every run, so remaking all of them churns).
// Needs qpdf (the reference implementation of PDF encryption) on the PATH. The page is synthetic:
// "Protected" in Helvetica (too little text to count as real, so the pipeline reads it) and a title.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const doc = await PDFDocument.create({ updateMetadata: false });
doc.setTitle('Secret title');
const font = await doc.embedFont(StandardFonts.Helvetica);
doc.addPage([612, 792]).drawText('Protected', { x: 72, y: 700, size: 12, font });
const plain = join(mkdtempSync(join(tmpdir(), 'clearscan-encrypted-')), 'plain.pdf');
writeFileSync(plain, await doc.save({ useObjectStreams: false }));

const variants: Record<string, string[]> = {
  // RC4, 40-bit key (revision 2) and 128-bit (revision 3).
  'rc4-40': ['--allow-weak-crypto', '--encrypt', '', 'owner', '40', '--'],
  'rc4-128': ['--allow-weak-crypto', '--encrypt', '', 'owner', '128', '--use-aes=n', '--'],
  // AES-128 (revision 4), with object streams.
  'aes-128': ['--object-streams=generate', '--encrypt', '', 'owner', '128', '--use-aes=y', '--'],
  // AES-256 (revision 6), with object streams.
  'aes-256': ['--object-streams=generate', '--encrypt', '', 'owner', '256', '--'],
  // Refused: changes forbidden; copying text forbidden.
  'no-modify': ['--encrypt', '', 'owner', '256', '--modify=none', '--'],
  'no-extract': ['--encrypt', '', 'owner', '256', '--extract=n', '--'],
  // Opened with a password (ADR 53): user password "user", owner password "owner", every revision.
  'user-rc4-40': ['--allow-weak-crypto', '--encrypt', 'user', 'owner', '40', '--'],
  'user-rc4-128': ['--allow-weak-crypto', '--encrypt', 'user', 'owner', '128', '--use-aes=n', '--'],
  'user-aes-128': ['--object-streams=generate', '--encrypt', 'user', 'owner', '128', '--use-aes=y', '--'],
  'user-aes-256-r5': ['--object-streams=generate', '--encrypt', 'user', 'owner', '256', '--force-R5', '--'],
  'user-aes-256': ['--encrypt', 'user', 'owner', '256', '--'],
  // Printing only, as many statements are made: converts once its password is given.
  'user-no-changes': ['--encrypt', 'user', 'owner', '256', '--modify=none', '--extract=n', '--'],
  // A password with accents: PDFDocEncoding up to revision 4, UTF-8 from revision 5.
  'user-accented-rc4-128': [
    '--allow-weak-crypto',
    '--encrypt',
    'pässwörd',
    'owner',
    '128',
    '--use-aes=n',
    '--',
  ],
  'user-accented-aes-256': ['--encrypt', 'pässwörd', 'owner', '256', '--'],
  // Characters PDFDocEncoding places apart from Latin-1 (the euro sign, a dash, Polish ł).
  'user-euro-rc4-128': ['--allow-weak-crypto', '--encrypt', '€uro–ł', 'owner', '128', '--use-aes=n', '--'],
};
const only = process.argv.slice(2);
for (const [name, args] of Object.entries(variants)) {
  if (only.length && !only.includes(name)) continue;
  // --static-id keeps the file ID fixed; AES IVs are random, so the files still differ on each run.
  execFileSync('qpdf', ['--static-id', plain, ...args, join(here, `${name}.pdf`)]);
}
