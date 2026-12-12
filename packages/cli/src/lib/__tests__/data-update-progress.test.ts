/**
 * What `dorkos` prints while the server updates its data: the contract's exact
 * lines for the four steps, the reminder running for the whole update and
 * stopped before the last line, and the Ctrl+C line only until the data is
 * updated. The reminder's own timing is `update-reminder.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { installDataUpdateProgress, type ProgressProcess } from '../data-update-progress.js';

const HOOK = Symbol.for('dorkos.desktop.migrationPhase');

/** A fake process that records lines, the reminder starting and stopping, and Ctrl+C. */
function fakeProcess() {
  const lines: string[] = [];
  const state = { now: 0, ctrlC: undefined as (() => void) | undefined };
  const startReminder = (startedAt: number) => {
    lines.push(`[reminder from ${startedAt}]`);
    return () => lines.push('[reminder stopped]');
  };
  const proc: ProgressProcess = {
    write: (line) => lines.push(line),
    prependListener: (_signal, listener) => (state.ctrlC = listener),
    off: (_signal, listener) => {
      if (state.ctrlC === listener) state.ctrlC = undefined;
    },
    now: () => state.now,
    startReminder,
  };
  return { proc, lines, state };
}

/** Install the printer into a fresh scope and return its hook. */
function install(proc: ProgressProcess) {
  const scope: Record<symbol, unknown> = {};
  installDataUpdateProgress(scope, proc);
  return scope[HOOK] as (event: object) => void;
}

describe('installDataUpdateProgress', () => {
  it('prints each of the four steps, reminds until the end, and says how long it took', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);
    const at = (ms: number, event: object) => {
      state.now = ms;
      hook(event);
    };

    at(1_000, { phase: 'start', pending: 4, total: 4, firstBoot: false });
    at(0, { phase: 'step', step: 1, total: 4, name: 'backup' });
    at(25_000, { phase: 'step', step: 2, total: 4, name: 'update' });
    at(30_004, { phase: 'heartbeat', elapsedMs: 30_004 });
    at(35_000, { phase: 'alive', step: 'database opened' });
    at(100_000, { phase: 'heartbeat', elapsedMs: 100_000 });
    at(120_000, { phase: 'updated' });
    at(120_000, { phase: 'step', step: 3, total: 4, name: 'check-chats' });
    at(200_000, { phase: 'step', step: 4, total: 4, name: 'start' });
    at(253_000, { phase: 'end' });
    at(300_000, { phase: 'alive', step: 'routes mounted' });

    expect(lines).toEqual([
      '[reminder from 1000]',
      'Backing up your data (step 1 of 4)',
      'Updating your data (step 2 of 4)',
      'Checking open chats (step 3 of 4)',
      'Starting DorkOS (step 4 of 4)',
      '[reminder stopped]',
      'Data updated in 4 min 12 s.',
    ]);
    expect(state.ctrlC).toBeUndefined();
  });

  it('says what failed, claiming nothing changed only before the data is updated', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);

    hook({ phase: 'start', pending: 4, total: 4, firstBoot: false });
    hook({ phase: 'failed', step: 2, total: 4, error: 'no such table: made_up', changed: false });
    hook({ phase: 'start', pending: 40, total: 4, firstBoot: false });
    hook({
      phase: 'failed',
      step: 2,
      total: 4,
      error: 'no such table: made_up',
      changed: false,
      migration: { index: 12, total: 40, tag: '0042_agent_ids' },
    });
    hook({ phase: 'start', pending: 4, total: 4, firstBoot: false });
    hook({ phase: 'failed', step: 4, total: 4, error: 'port in use', changed: true });

    expect(lines).toEqual([
      '[reminder from 0]',
      '[reminder stopped]',
      "Couldn't update your data. Nothing was changed.",
      'Step 2 of 4: no such table: made_up',
      '[reminder from 0]',
      '[reminder stopped]',
      "Couldn't update your data. Nothing was changed.",
      'Step 2 of 4: no such table: made_up',
      'Migration 12 of 40 (0042_agent_ids)',
      '[reminder from 0]',
      '[reminder stopped]',
      "Couldn't update your data.",
      'Step 4 of 4: port in use',
    ]);
    expect(state.ctrlC).toBeUndefined();
  });

  it('on Ctrl+C stops the reminder first, and says nothing is lost only before the data is updated', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);
    hook({ phase: 'start', pending: 1, total: 4, firstBoot: false });

    state.ctrlC?.();
    expect(lines).toEqual([
      '[reminder from 0]',
      '[reminder stopped]',
      'Stopped. Nothing is lost, but the update starts over next time.',
    ]);

    lines.length = 0;
    hook({ phase: 'start', pending: 1, total: 4, firstBoot: false });
    hook({ phase: 'updated' });
    state.ctrlC?.();
    expect(lines).toEqual(['[reminder from 0]', '[reminder stopped]']);
  });

  it('drops zero parts from the time, and leaves a hook already there alone', () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);
    hook({ phase: 'start', pending: 1, total: 4, firstBoot: false });
    state.now = 60 * 60 * 1000;
    hook({ phase: 'end' });
    hook({ phase: 'start', pending: 1, total: 4, firstBoot: false });
    state.now += 2 * 60 * 1000;
    hook({ phase: 'end' });
    expect(lines.filter((line) => !line.startsWith('['))).toEqual([
      'Data updated in 1 h.',
      'Data updated in 2 min.',
    ]);

    const desktop = () => {};
    const scope: Record<symbol, unknown> = { [HOOK]: desktop };
    installDataUpdateProgress(scope, proc);
    expect(scope[HOOK]).toBe(desktop);
  });

  it("prints nothing for a new install's first start, or a start with nothing to update", () => {
    const { proc, lines, state } = fakeProcess();
    const hook = install(proc);

    hook({ phase: 'boot-step', name: 'check-chats' });
    hook({ phase: 'alive', step: 'routes mounted' });
    hook({ phase: 'boot-failed', name: 'check-chats', error: 'port in use' });
    hook({ phase: 'start', pending: 244, total: 4, firstBoot: true });
    hook({ phase: 'step', step: 2, total: 4, name: 'update' });
    hook({ phase: 'heartbeat', elapsedMs: 30_000 });
    hook({ phase: 'end' });

    expect(lines).toEqual([]);
    expect(state.ctrlC).toBeUndefined();
  });
});
