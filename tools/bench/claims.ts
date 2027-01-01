// Sentences that depend on the results but can't be filled in: a new figure may make them false, not
// just out of date. claims.test.ts fails then, and the sentence needs rewriting (ADR 80).
import type { FullResults } from '../../apps/web/vite/figures.ts';
import manifest from './corpus-v1.json' with { type: 'json' };

export interface Claim {
  file: string;
  /** As in the file, but for line breaks. */
  text: string;
  holds: (r: FullResults) => boolean;
}

const HOME = 'apps/web/index.html';
const BAD_OCR = 'apps/web/fix-bad-ocr-pdf/index.html';
const MAKE = 'apps/web/make-scanned-pdf-searchable/index.html';
const HINDI = 'apps/web/ocr-hindi-pdf/index.html';
const README = 'README.md';

/** Differences up to this many percentage points are no difference, as in the gate. */
const CLOSE = 0.1;

const scores = (r: FullResults, id: string) => {
  const found = r.categories[id];
  if (!found) throw new Error(`claims.ts: the results have no category ${id}`);
  return found;
};
const cer = (r: FullResults, id: string) => scores(r, id).ocr.cer;
const close = (a: number, b: number) => Math.abs(a - b) < CLOSE + 1e-9;

const corpus: { id: string; language?: string; source?: string }[] = manifest.categories;
const real = corpus.filter((c) => c.source);
const same = (a: Iterable<string>, b: string[]) => [...new Set(a)].sort().join() === [...b].sort().join();
const nineLanguages = () =>
  same(
    corpus.map((c) => c.language ?? 'eng'),
    ['eng', 'fra', 'deu', 'spa', 'por', 'hin', 'urd', 'ara', 'chi_sim'],
  );
const mostlySimulated = (r: FullResults) => r.real.ocr.pages < r.overall.ocr.pages / 2;

export const CLAIMS: Claim[] = [
  {
    file: HOME,
    text: 'Very accurate on clean print: about 4 characters in 10,000 came out wrong',
    holds: (r) => Math.round(cer(r, 'scan-200') * 100) === 4,
  },
  {
    file: HOME,
    text: 'Poor scans are harder.',
    holds: (r) => ['typescripts', 'letters'].every((id) => cer(r, id) > cer(r, 'scan-200') + 1),
  },
  {
    file: HOME,
    text: 'English, French, German, Spanish, Portuguese and Hindi read best.',
    holds: (r) => {
      const best = ['scan-200', 'french', 'german', 'spanish', 'portuguese', 'hindi'].map((id) => cer(r, id));
      return Math.max(...best) < Math.min(...['arabic', 'chinese', 'urdu'].map((id) => cer(r, id)));
    },
  },
  { file: HOME, text: 'Most printed Urdu reads poorly', holds: (r) => cer(r, 'urdu') > 10 },
  {
    file: HOME,
    text: 'test pages in nine languages, most of them simulated scans.',
    holds: (r) => nineLanguages() && mostlySimulated(r),
  },
  {
    file: README,
    text: 'turning it on closes most of the gap on the photos and typed letters.',
    holds: (r) =>
      ['photo', 'letters'].every((id) => {
        const { ocr, reference, referenceLocal } = scores(r, id);
        return reference.cer - referenceLocal.cer > (reference.cer - ocr.cer) / 2;
      }),
  },
  {
    file: README,
    text: 'On the 1827 book the two are too close to call.',
    holds: (r) => close(cer(r, 'historical-1827'), scores(r, 'historical-1827').reference.cer),
  },
  {
    file: README,
    text: 'are real: a book from 1827, typewritten reports and typed letters.',
    holds: () =>
      same(
        real.map((c) => c.id),
        ['historical-1827', 'typescripts', 'letters'],
      ),
  },
  {
    file: README,
    text: 'reads poorly: about one character in five is wrong.',
    holds: (r) => Math.round(100 / cer(r, 'urdu')) === 5,
  },
  {
    file: README,
    text: 'Accuracy is measured in English, French, German, Spanish, Portuguese, Hindi, Urdu, Arabic and Simplified Chinese, all but English on simulated pages only.',
    holds: () => nineLanguages() && real.every((c) => (c.language ?? 'eng') === 'eng'),
  },
  {
    file: BAD_OCR,
    text: 'Other settings narrow some of these gaps.',
    holds: (r) =>
      ['scan-200', 'skewed', 'letters', 'register-columns'].some((id) => {
        const { ocr, reference, referenceLocal } = scores(r, id);
        return ocr.cer < referenceLocal.cer && referenceLocal.cer < reference.cer - CLOSE;
      }),
  },
  {
    file: BAD_OCR,
    text: 'The text you copy out of the new PDF scores almost the same as the OCR itself.',
    holds: (r) => close(r.overall.ocr.cer, r.overall.layer.cer),
  },
  {
    file: MAKE,
    text: 'Poor scans still lose text',
    holds: (r) => r.real.ocr.cer > 1,
  },
  {
    file: HINDI,
    text: 'Text copied out of the finished PDF scores about the same as the OCR.',
    holds: (r) => close(cer(r, 'hindi'), scores(r, 'hindi').layer.cer),
  },
  {
    file: HINDI,
    text: 'Those pages are synthetic',
    holds: () => !real.some((c) => c.language === 'hin'),
  },
];

export const brokenClaims = (r: FullResults): Claim[] => CLAIMS.filter((claim) => !claim.holds(r));
