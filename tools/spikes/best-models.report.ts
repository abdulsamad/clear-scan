// Scores the runs saved by best-models.spike.ts, with the benchmark's own scoring.
//   node tools/spikes/best-models.report.ts [pr|full] [--examples]

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { corpusDir, manifestPath, repoRoot, truthDir } from '../bench/paths.ts';
import { aggregate, normalize, scorePage } from '../bench/score.ts';

interface Run {
  id: string;
  model: 'fast' | 'best' | 'stock';
  repeat: number;
  browser: string;
  load: number;
  peakMb: number;
  problems: string[];
  texts: string[];
  seconds: number[];
}
const set = process.argv.includes('full') ? 'full' : 'pr';
const dir = join(repoRoot, '.cache/best-models', set);
const runs = readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Run);
const { categories } = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  categories: { id: string; unspaced?: boolean }[];
};
const mean = (n: number[]) => n.reduce((a, b) => a + b, 0) / n.length;

/** For each token of `ref`, the output token aligned with it (undefined if it was missed). */
function aligned(out: string[], ref: string[]): (string | undefined)[] {
  const cost = Array.from({ length: ref.length + 1 }, (_, i) =>
    Array.from({ length: out.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)),
  );
  const at = (i: number, j: number) => cost[i]?.[j] ?? Infinity;
  for (let i = 1; i <= ref.length; i++)
    for (let j = 1; j <= out.length; j++)
      (cost[i] as number[])[j] = Math.min(
        at(i - 1, j - 1) + (ref[i - 1] === out[j - 1] ? 0 : 1),
        at(i - 1, j) + 1,
        at(i, j - 1) + 1,
      );
  const result: (string | undefined)[] = new Array(ref.length).fill(undefined);
  let [i, j] = [ref.length, out.length];
  while (i && j) {
    if (at(i, j) === at(i - 1, j - 1) + (ref[i - 1] === out[j - 1] ? 0 : 1)) result[--i] = out[--j];
    else if (at(i, j) === at(i - 1, j) + 1) i--;
    else j--;
  }
  return result;
}

console.log(`corpus ${corpusDir}, set ${set}`);
for (const { id, unspaced } of categories) {
  const of = (model: Run['model']) =>
    runs.filter((r) => r.id === id && r.model === model).sort((a, b) => a.repeat - b.repeat);
  const [fast, best, stock] = [of('fast'), of('best'), of('stock')];
  const [f, b] = [fast[0], best[0]];
  if (!f || !b) continue;
  const truth = (
    JSON.parse(readFileSync(join(truthDir, `${id}.json`), 'utf8')) as { pages: string[] }
  ).pages.slice(0, f.texts.length);
  const score = (run: Run) => truth.map((t, i) => scorePage(run.texts[i] ?? '', t, !unspaced));
  const [sf, sb] = [score(f), score(b)];
  const difference = sb.map((s, i) => s.charErrors - (sf[i]?.charErrors ?? 0));
  const same = (list: Run[]) => list.every((r) => r.texts.join('\f') === list[0]?.texts.join('\f'));
  console.log(
    JSON.stringify({
      id,
      pages: truth.length,
      cer: [aggregate(sf).cer, aggregate(sb).cer],
      wer: [aggregate(sf).wer, aggregate(sb).wer],
      better: difference.filter((d) => d < 0).length,
      worse: difference.filter((d) => d > 0).length,
      same: difference.filter((d) => d === 0).length,
      errors: [sf.map((s) => s.charErrors), sb.map((s) => s.charErrors)],
      chars: sf.map((s) => s.refChars),
      secondsPerPage: [fast, best].map((list) => list.map((r) => Number(mean(r.seconds).toFixed(2)))),
      peakMb: [fast, best].map((list) => list.map((r) => Math.round(r.peakMb))),
      repeatsIdentical: [same(fast), same(best)],
      load: [...fast, ...best].map((r) => Number(r.load.toFixed(1))),
      problems: [...new Set([...fast, ...best].flatMap((r) => r.problems))].slice(0, 4),
      browser: f.browser,
      ...(stock[0]
        ? {
            stock: {
              cer: aggregate(score(stock[0])).cer,
              errors: score(stock[0]).map((s) => s.charErrors),
              secondsPerPage: stock.map((r) => Number(mean(r.seconds).toFixed(2))),
              problems: [...new Set(stock.flatMap((r) => r.problems))].slice(0, 4),
            },
          }
        : {}),
    }),
  );
  if (!process.argv.includes('--examples')) continue;
  const split = (text: string) => (unspaced ? Array.from(normalize(text)) : normalize(text).split(' '));
  for (const [page, t] of truth.entries()) {
    const ref = split(t);
    const [af, ab] = [aligned(split(f.texts[page] ?? ''), ref), aligned(split(b.texts[page] ?? ''), ref)];
    for (const [winner, right, wrong] of [
      ['best', ab, af],
      ['fast', af, ab],
    ] as const) {
      const won = ref.flatMap((word, i) =>
        right[i] === word && wrong[i] !== word ? [`${word} (read ${wrong[i] ?? 'nothing'})`] : [],
      );
      console.log(`  p${page + 1} only ${winner} right: ${won.length}: ${won.slice(0, 12).join(' | ')}`);
    }
  }
}
