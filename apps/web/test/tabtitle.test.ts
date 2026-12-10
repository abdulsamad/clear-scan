import { describe, expect, it } from 'vitest';
import { finishedTitle, percentRead, titleStage, workingTitle } from '../src/tabtitle';

const alone = { at: 1, of: 1 };

describe('percentRead', () => {
  it('floors, and never reaches 100 before the file is done', () => {
    expect(percentRead(0, 10)).toBe(0);
    expect(percentRead(1, 3)).toBe(33);
    expect(percentRead(2, 3)).toBe(66);
    expect(percentRead(199, 200)).toBe(99);
    expect(percentRead(200, 200)).toBe(99);
  });
  it('is 0 when the total is not known', () => {
    expect(percentRead(5, 0)).toBe(0);
  });
});

describe('titleStage', () => {
  it('reads pages during recognition, saves while assembling, and starts before that', () => {
    expect(titleStage({ stage: 'recognizing', done: 4, total: 10 })).toEqual({
      kind: 'reading',
      done: 4,
      total: 10,
    });
    expect(titleStage({ stage: 'assembling', done: 4, total: 10 })).toEqual({ kind: 'saving' });
    expect(titleStage({ stage: 'saving', done: 10, total: 10 })).toEqual({ kind: 'saving' });
    for (const stage of ['downloading', 'opening', 'starting-engine'] as const)
      expect(titleStage({ stage, done: 0, total: 0 })).toEqual({ kind: 'starting' });
  });
});

describe('workingTitle', () => {
  it('shows the percent of a lone file, then saving, then starting', () => {
    expect(workingTitle('ClearScan', { kind: 'reading', done: 5, total: 12 }, alone)).toBe('41% - ClearScan');
    expect(workingTitle('ClearScan', { kind: 'saving' }, alone)).toBe('Saving - ClearScan');
    expect(workingTitle('ClearScan', { kind: 'starting' }, alone)).toBe('Starting - ClearScan');
  });
  it('adds the file position when the run has several files', () => {
    expect(workingTitle('ClearScan', { kind: 'reading', done: 42, total: 100 }, { at: 2, of: 5 })).toBe(
      '42% - file 2 of 5 - ClearScan',
    );
    expect(workingTitle('ClearScan', { kind: 'starting' }, { at: 1, of: 2 })).toBe(
      'Starting - file 1 of 2 - ClearScan',
    );
  });
});

describe('finishedTitle', () => {
  it('says done when something finished and nothing failed', () => {
    expect(finishedTitle('ClearScan', { finished: 2, failed: 0, locked: 0 })).toBe('Done - ClearScan');
  });
  it('says so when any file failed, even if others finished', () => {
    expect(finishedTitle('ClearScan', { finished: 0, failed: 1, locked: 0 })).toBe(
      'Finished with errors - ClearScan',
    );
    expect(finishedTitle('ClearScan', { finished: 3, failed: 1, locked: 0 })).toBe(
      'Finished with errors - ClearScan',
    );
  });
  it('asks the visitor back when a file waits for its password, unless one failed (ADR 53)', () => {
    expect(finishedTitle('ClearScan', { finished: 2, failed: 0, locked: 1 })).toBe(
      'Needs a password - ClearScan',
    );
    expect(finishedTitle('ClearScan', { finished: 0, failed: 0, locked: 1 })).toBe(
      'Needs a password - ClearScan',
    );
    expect(finishedTitle('ClearScan', { finished: 1, failed: 1, locked: 1 })).toBe(
      'Finished with errors - ClearScan',
    );
  });
  it('leaves the plain title when every file was cancelled', () => {
    expect(finishedTitle('ClearScan', { finished: 0, failed: 0, locked: 0 })).toBeNull();
  });
});
