// What the tab's title says while files convert: visitors are told to keep the tab visible, so they
// glance at the tab strip. Pure text, no DOM; main.ts decides when to show it.

import type { OcrProgress } from '@clearscan/core';

/** Where a running file is: opening or starting up, reading pages, or building and saving the PDF. */
export type TitleStage =
  { kind: 'starting' } | { kind: 'reading'; done: number; total: number } | { kind: 'saving' };

/** The stage the title shows for a progress report: reading, building and saving, or the rest. */
export function titleStage({ stage, done, total }: OcrProgress): TitleStage {
  if (stage === 'recognizing') return { kind: 'reading', done, total };
  if (stage === 'assembling' || stage === 'saving') return { kind: 'saving' };
  return { kind: 'starting' }; // downloading the engine, opening the file, starting the engine
}

/** Pages read as a whole percent: never 100 until the file is done, so the title never says so early. */
export function percentRead(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(99, Math.floor((done / total) * 100));
}

/**
 * The title while a file converts: "42% - brand", or "42% - file 2 of 5 - brand" when this run of the
 * queue has more than one file. `files` counts every file of the run: those that have ended, the
 * running one and the queued ones.
 */
export function workingTitle(brand: string, stage: TitleStage, files: { at: number; of: number }): string {
  const head =
    stage.kind === 'starting'
      ? 'Starting'
      : stage.kind === 'saving'
        ? 'Saving'
        : `${percentRead(stage.done, stage.total)}%`;
  const parts = [head];
  if (files.of > 1) parts.push(`file ${files.at.toLocaleString()} of ${files.of.toLocaleString()}`);
  parts.push(brand);
  return parts.join(' - ');
}

/**
 * The title once the queue has emptied, or `null` for the plain one: nothing to report when every file
 * was cancelled. A single failure is worth a glance back even if other files are done, and so is a file
 * that waits for its password (ADR 53).
 */
export function finishedTitle(
  brand: string,
  outcome: { finished: number; failed: number; locked: number },
): string | null {
  if (outcome.failed) return `Finished with errors - ${brand}`;
  if (outcome.locked) return `Needs a password - ${brand}`;
  if (outcome.finished) return `Done - ${brand}`;
  return null;
}
