/**
 * Print the server's data update in the terminal while `dorkos` starts.
 *
 * After an upgrade the first start backs up and updates the local database,
 * which takes minutes on a big install. The server reports each step to a hook
 * on a process global (`startup/boot-watch/migration-phase.ts`); the
 * CLI leaves one there before it imports the server, and prints one line per
 * step (the backup, the update, checking open chats, starting DorkOS), a
 * reminder every 30 seconds, and how it ended once DorkOS listens. A start with nothing to
 * update sends boot beats (`alive`) and names its last two steps (`boot-step`),
 * and a new install's first start (`firstBoot`) is not an update, so both print
 * nothing.
 *
 * @module lib/data-update-progress
 */
import { formatElapsed } from '../../server/lib/format-duration.js';

/** Where the server looks for the hook. Mirrors the server's own copy. */
const MIGRATION_PHASE = Symbol.for('dorkos.desktop.migrationPhase');

/** How often a long step gets a "still updating" line. */
const STILL_UPDATING_MS = 30_000;

/** Each step's line, by the name the server gives it (`DATA_UPDATE_STEPS` there). */
const STEP_LABELS: Record<string, string> = {
  backup: 'Backing up your data',
  update: 'Updating your data',
  'check-chats': 'Checking open chats',
  start: 'Starting DorkOS',
};

/** What the server tells the hook. Mirrors `MigrationPhaseEvent` in the server. */
type MigrationPhaseEvent =
  /** The server's boot beat (`boot-progress.ts`): counts toward the reminder in steps 3 and 4. */
  | { phase: 'alive'; step: string }
  | { phase: 'start'; pending: number; total: number; firstBoot: boolean }
  /** The migrations run in a worker thread; the terminal ignores it. */
  | { phase: 'in-worker' }
  | { phase: 'step'; step: number; total: number; name: string }
  | { phase: 'heartbeat'; elapsedMs: number }
  /** The data is updated: a quit now no longer starts it over. */
  | { phase: 'updated' }
  | { phase: 'end' }
  /** `migration`: the one it stopped in, only when it stopped inside one; printed for support. */
  | {
      phase: 'failed';
      step: number;
      total: number;
      error: string;
      changed?: boolean;
      migration?: { index: number; total: number; tag: string };
    }
  /** A start with nothing to update, at step 3 or 4 or stopped there; the terminal prints none. */
  | { phase: 'boot-step'; name: string }
  | { phase: 'boot-failed'; name: string; error: string };

/** The process surface the printer uses; a test passes its own. */
export interface ProgressProcess {
  /** Where the lines go. */
  write: (line: string) => void;
  /** Runs first on Ctrl+C. */
  prependListener: (signal: 'SIGINT', listener: () => void) => unknown;
  /** Removes it once the update is over. */
  off: (signal: 'SIGINT', listener: () => void) => unknown;
  /** Milliseconds now. */
  now: () => number;
}

const realProcess: ProgressProcess = {
  write: (line) => process.stdout.write(`${line}\n`),
  prependListener: (signal, listener) => process.prependListener(signal, listener),
  off: (signal, listener) => process.off(signal, listener),
  now: () => Date.now(),
};

/**
 * Leave the hook that prints the data update, unless one is already there.
 *
 * @param scope - Where the server looks; `globalThis` by default.
 * @param proc - Output, Ctrl+C and the clock; the real process by default.
 */
export function installDataUpdateProgress(
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>,
  proc: ProgressProcess = realProcess
): void {
  if (scope[MIGRATION_PHASE]) return;
  let startedAt = 0;
  let reminders = 0;
  // Between `start` and `end` or `failed`, for an install that had data to update.
  let watching = false;
  // Says it only: the server's own listener, next in line, stops the process at
  // once (`migration-phase.ts`), so a worker deep in one statement can't hold it.
  const onCtrlC = () => {
    proc.write('Stopped. Nothing is lost, but the update starts over next time.');
  };
  /** The reminder, once per 30 s of the whole update, whichever step it is in. */
  const remind = () => {
    const elapsedMs = proc.now() - startedAt;
    if (Math.floor(elapsedMs / STILL_UPDATING_MS) <= reminders) return;
    reminders = Math.floor(elapsedMs / STILL_UPDATING_MS);
    proc.write(`  Still updating · ${formatElapsed(elapsedMs)}`);
  };
  scope[MIGRATION_PHASE] = (event: MigrationPhaseEvent) => {
    if (event.phase === 'start') watching = event.firstBoot !== true;
    if (!watching) return;
    switch (event.phase) {
      case 'start':
        startedAt = proc.now();
        proc.prependListener('SIGINT', onCtrlC);
        break;
      case 'step': {
        const label = STEP_LABELS[event.name] ?? 'Updating your data';
        proc.write(`${label} (step ${event.step} of ${event.total})`);
        break;
      }
      case 'heartbeat':
      case 'alive':
        remind();
        break;
      case 'updated':
        proc.off('SIGINT', onCtrlC);
        break;
      case 'end':
        watching = false;
        proc.off('SIGINT', onCtrlC);
        proc.write(`Data updated in ${formatElapsed(proc.now() - startedAt)}.`);
        break;
      case 'failed':
        watching = false;
        proc.off('SIGINT', onCtrlC);
        // In steps 3 and 4 the data is already updated, so the line does not say otherwise.
        proc.write(`Couldn't update your data.${event.changed ? '' : ' Nothing was changed.'}`);
        proc.write(`Step ${event.step} of ${event.total}: ${event.error}`);
        if (event.migration) {
          const { index, total, tag } = event.migration;
          proc.write(`Migration ${index} of ${total} (${tag})`);
        }
        break;
    }
  };
}
