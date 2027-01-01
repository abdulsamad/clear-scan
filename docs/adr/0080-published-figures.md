# 80. Published accuracy figures come from one file, updated through a pull request

Date: 2027-01-01 - Status: accepted

## Context

README, `BENCHMARK.md`, the home page and the guides quote the full benchmark. The figures were typed by hand in each
place. A test compared the guides' two-decimal figures with `BENCHMARK.md`, but nothing checked the rounded ones, the
"real pages" rows were worked out by hand, and a new weekly run changed nothing until someone noticed.

## Decision

- **One source:** `tools/bench/baseline-full-linux.json`, the full run the gate already compares with. What is
  published is what was last accepted. The benchmark now also totals the real scans (`real`) from its edit counts.
- **Placeholders, filled at build time:** `%BENCH_SCAN_200_CER%` and the like (`apps/web/vite/figures.ts`), as
  `brand.json`'s are. One the results don't have fails the build.
- **`BENCHMARK.md` and README's marked parts are generated** (`pnpm bench:report`), since GitHub shows them as they
  are. A unit test fails if they don't match the results.
- **Sentences that a new figure could make false** ("too close to call") are listed in `tools/bench/claims.ts`, each
  with its condition. A unit test fails when one no longer holds, or is no longer in its file. They are rewritten by
  hand.
- **The weekly run only compares.** Its summary page lists the published figures that changed, also when the gate
  fails. The date, speed and versions alone are not a change.
- **A maintainer publishes, with `pnpm bench:update`.** It takes the last full run on `main`, shows old and new figures,
  and after a yes pushes the branch `benchmark-figures` and opens its pull request, or updates it. It never merges. A
  regression is named in the title and warned about first. Results are checked before use: the full set, from Linux,
  plain numbers and text.

## Alternatives

- **A workflow that opens the pull request:** needs a job with write access and a repository setting that lets Actions
  open pull requests, and its checks wait for an approval click. Every change is reviewed by a person anyway, so the
  same person can start it.
- **A personal access token or a GitHub App:** checks would start by themselves, for a long-lived secret to keep.
- **Running the benchmark on the maintainer's computer:** macOS scores differ from Linux ones (ADR 3).

## Consequences

- A changed figure stays unpublished until someone runs the command. Only a regression turns the weekly run red.
- The quick benchmark can't publish: the command refuses anything but the full set.
- Commits made by hand on `benchmark-figures` are never overwritten: the new figures are then offered as a comment.
- Homebrew's Tesseract isn't pinned in the weekly run, so a new release can change its columns.
- Speed, and limits measured elsewhere (ADR 57), are still written by hand.
- Supersedes the figures test of ADR 54.
