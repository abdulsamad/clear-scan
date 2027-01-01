// `pnpm bench:update`: publishes the figures of the last full benchmark on main through a pull request
// (ADR 80). It runs on a maintainer's computer so that nothing on GitHub needs write access. It asks
// before it pushes, pushes only the branch below, and never merges.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { compare, parseResults } from './changes.ts';
import { repoRoot } from './paths.ts';

const BRANCH = 'benchmark-figures';
const BASELINE = 'tools/bench/baseline-full-linux.json';
const FILES = [BASELINE, 'BENCHMARK.md', 'README.md'];
/** Says which files the script committed, so a commit changed by hand since is never overwritten. */
const TRAILER = 'Benchmark-Tree';

const run = (command: string, args: string[], cwd = repoRoot) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const git = (...args: string[]) => run('git', args);
const succeeds = (...args: string[]) => {
  try {
    execFileSync('git', args, { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

async function confirm(question: string): Promise<boolean> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await Promise.race([
    input.question(`${question} (y/N) `),
    new Promise<string>((resolve) => input.once('close', () => resolve(''))),
  ]);
  input.close();
  return /^y(es)?$/i.test(answer.trim());
}

interface Run {
  databaseId: number;
  headSha: string;
  url: string;
}

function latestRun(): Run {
  const runs = JSON.parse(
    run('gh', [
      ...['run', 'list', '--workflow', 'full-benchmark.yml', '--branch', 'main', '--status', 'completed'],
      ...['--limit', '1', '--json', 'databaseId,headSha,url'],
    ]),
  ) as Run[];
  if (!runs[0]) throw new Error('No full benchmark has finished on main.');
  return runs[0];
}

/** The branch on GitHub, if it is there, and whether all of it is this script's own work. */
function publishedBranch(): { sha: string; tree: string; ours: boolean } | undefined {
  const sha = git('ls-remote', 'origin', `refs/heads/${BRANCH}`).split(/\s/)[0];
  if (!sha) return undefined;
  git('fetch', '--quiet', 'origin', sha);
  const tree = git('rev-parse', `${sha}^{tree}`);
  const commits = git('rev-list', `origin/main..${sha}`).split('\n').filter(Boolean);
  const trailer = git('log', '-1', `--format=%(trailers:key=${TRAILER},valueonly)`, sha);
  return { sha, tree, ours: commits.length === 0 || (commits.length === 1 && trailer === tree) };
}

async function main(work: string): Promise<void> {
  git('fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const latest = latestRun();
  const pull = (
    JSON.parse(
      run('gh', [
        ...['pr', 'list', '--head', BRANCH, '--base', 'main', '--state', 'open'],
        ...['--json', 'number,url,isCrossRepository'],
      ]),
    ) as { number: number; url: string; isCrossRepository: boolean }[]
  ).find((p) => !p.isCrossRepository);

  // A run from before the last accepted scores would put the old ones back.
  const accepted = git('log', '-1', '--format=%H', 'origin/main', '--', BASELINE);
  if (!succeeds('merge-base', '--is-ancestor', accepted, latest.headSha)) {
    console.log(`The published figures are newer than the last full benchmark (${latest.url}).`);
    return;
  }

  run('gh', ['run', 'download', String(latest.databaseId), '-n', 'benchmark-full', '-D', join(work, 'run')]);
  const scores = join(work, 'run/full-latest.json');
  if (!existsSync(scores))
    throw new Error(`The last full benchmark stopped before it had scores: ${latest.url}`);
  const results = parseResults(readFileSync(scores, 'utf8'));
  const published = parseResults(git('show', `origin/main:${BASELINE}`));
  const { changes, regressions, markdown } = compare(published, results);
  if (!changes.length) {
    console.log(`No published figure changed (${latest.url}).`);
    if (pull) console.log(`${pull.url} is still open with figures from an earlier run: consider closing it.`);
    return;
  }

  // Under the repository, so main's own generator finds the installed packages.
  mkdirSync(join(repoRoot, '.cache'), { recursive: true });
  const tree = mkdtempSync(join(repoRoot, '.cache/figures-'));
  try {
    git('worktree', 'add', '--quiet', '--detach', tree, 'origin/main');
    writeFileSync(join(tree, BASELINE), `${JSON.stringify(results, null, 2)}\n`);
    run(process.execPath, ['tools/bench/report.ts'], tree);
    run('git', ['add', ...FILES], tree);
    const newTree = run('git', ['write-tree'], tree);

    console.log(`\n${markdown}\n${run('git', ['diff', '--cached', '--stat'], tree)}\n`);
    const branch = publishedBranch();
    const body = `${markdown}\nFrom [the full benchmark](${latest.url}) of ${results.date}, by \`pnpm bench:update\`.\n`;
    const bodyFile = join(work, 'body.md');
    writeFileSync(bodyFile, body);

    if (branch && !branch.ours) {
      if (!pull) throw new Error(`The branch ${BRANCH} has commits made by hand and no pull request.`);
      console.log(`${pull.url} has commits made by hand, so its branch is left as it is.`);
      if (await confirm('Add the new figures to it as a comment?'))
        run('gh', ['pr', 'comment', String(pull.number), '--body-file', bodyFile]);
      return;
    }
    if (pull && branch?.tree === newTree) {
      console.log(`${pull.url} already has these figures.`);
      return;
    }
    const question = pull ? `Update ${pull.url}?` : `Push ${BRANCH} and open a pull request?`;
    if (!(await confirm(question))) return;

    const title = `${regressions.length ? 'Regression: a' : 'A'}ccuracy figures from the full benchmark of ${results.date}`;
    run('git', ['commit', '--quiet', '-m', title, '-m', `${TRAILER}: ${newTree}`], tree);
    // The lease fails the push if the branch has moved since it was checked above.
    const lease = `--force-with-lease=refs/heads/${BRANCH}:${branch?.sha ?? ''}`;
    run('git', ['push', '--quiet', lease, 'origin', `HEAD:refs/heads/${BRANCH}`], tree);
    if (pull) {
      run('gh', ['pr', 'edit', String(pull.number), '--title', title, '--body-file', bodyFile]);
      console.log(`Updated ${pull.url}`);
    } else {
      const create = ['pr', 'create', '--base', 'main', '--head', BRANCH];
      console.log(run('gh', [...create, '--title', title, '--body-file', bodyFile]));
    }
  } finally {
    git('worktree', 'remove', '--force', tree);
  }
}

const work = mkdtempSync(join(tmpdir(), 'bench-update-'));
try {
  await main(work);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
