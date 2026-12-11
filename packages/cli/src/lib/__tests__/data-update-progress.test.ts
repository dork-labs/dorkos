/**
 * What `dorkos` prints while the server updates its data: the contract's exact
 * lines, a reminder each 30 seconds, and the Ctrl+C line only while updating.
 */
import { describe, expect, it } from 'vitest';
import { installDataUpdateProgress, type ProgressProcess } from '../data-update-progress.js';

const HOOK = Symbol.for('dorkos.desktop.migrationPhase');

/** A fake process that records lines, the Ctrl+C listener and exits. */
function fakeProcess() {
  const lines: string[] = [];
  const exits: number[] = [];
  const state = { now: 0, ctrlC: undefined as (() => void) | undefined };
  const proc: ProgressProcess = {
    write: (line) => lines.push(line),
    prependListener: (_signal, listener) => (state.ctrlC = listener),
    off: (_signal, listener) => {
      if (state.ctrlC === listener) state.ctrlC = undefined;
    },
    exit: (code) => exits.push(code),
    now: () => state.now,
  };
  return { proc, lines, exits, state };
}

/** Install the printer into a fresh scope and return its hook. */
function install(proc: ProgressProcess) {
  const scope: Record<symbol, unknown> = {};
  installDataUpdateProgress(scope, proc);
  return scope[HOOK] as (event: object) => void;
}

describe('installDataUpdateProgress', () => {
  it('prints each step, a reminder every 30 s, and the time it took', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);

    hook({ phase: 'start', pending: 4, total: 5, firstBoot: false });
    hook({ phase: 'step', step: 1, total: 5, name: 'backup' });
    hook({ phase: 'heartbeat', elapsedMs: 25_000 });
    hook({ phase: 'step', step: 2, total: 5, name: '0241_made_up' });
    hook({ phase: 'heartbeat', elapsedMs: 30_004 });
    hook({ phase: 'heartbeat', elapsedMs: 35_000 });
    hook({ phase: 'heartbeat', elapsedMs: 100_000 });
    state.now = (6 * 60 + 24) * 1000;
    hook({ phase: 'end' });

    expect(lines).toEqual([
      'Updating your data (step 1 of 5)',
      'Updating your data (step 2 of 5)',
      '  Still updating · 30 s',
      '  Still updating · 1 min 40 s',
      'Data updated in 6 min 24 s.',
    ]);
    expect(state.ctrlC).toBeUndefined();
  });

  it('says what failed, and stops listening for Ctrl+C', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);

    hook({ phase: 'start', pending: 4, total: 5, firstBoot: false });
    hook({ phase: 'failed', step: 3, total: 5, error: 'no such table: made_up' });

    expect(lines).toEqual([
      "Couldn't update your data. Nothing was changed.",
      'Step 3 of 5: no such table: made_up',
    ]);
    expect(state.ctrlC).toBeUndefined();
  });

  it('on Ctrl+C during the update, says nothing is lost and exits', () => {
    const { proc, lines, exits, state } = fakeProcess();
    const hook = install(proc);
    hook({ phase: 'start', pending: 1, total: 2, firstBoot: false });

    state.ctrlC?.();

    expect(lines).toEqual(['Stopped. Nothing is lost, but the update starts over next time.']);
    expect(exits).toEqual([130]);
  });

  it('formats long updates in hours and leaves a hook already there alone', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);
    hook({ phase: 'start', pending: 1, total: 2, firstBoot: false });
    state.now = (64 * 60 + 9) * 1000;
    hook({ phase: 'end' });
    expect(lines).toEqual(['Data updated in 1 h 4 min.']);

    const desktop = () => {};
    const scope: Record<symbol, unknown> = { [HOOK]: desktop };
    installDataUpdateProgress(scope, proc);
    expect(scope[HOOK]).toBe(desktop);
  });

  it("prints nothing for a new install's first start", () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);

    hook({ phase: 'start', pending: 244, total: 244, firstBoot: true });
    hook({ phase: 'step', step: 1, total: 244, name: '0000_made_up' });
    hook({ phase: 'heartbeat', elapsedMs: 30_000 });
    hook({ phase: 'end' });

    expect(lines).toEqual([]);
    expect(state.ctrlC).toBeUndefined();
  });
});
