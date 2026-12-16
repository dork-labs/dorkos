/**
 * A slow start on a big install: the supervisor waits while the child keeps
 * talking, gives up on silence, and holds every start to one overall cap. A data
 * update suspends the silence window for its own, shorter liveness window, but
 * not the cap, and fails as a data update the progress window can explain.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MIGRATION_LIVENESS_MS,
  STARTUP_SILENCE_MS,
  STARTUP_TIMEOUT_MS,
} from '../../shared/boot-timeouts';
import {
  devChildAt,
  getLogMock,
  startupError,
  useServerProcessHarness,
} from './server-process.fixtures';
import type { MockServerProcess } from './server-child-mock';

vi.mock('electron', () => import('./electron-mock'));
vi.mock('electron-log', () => import('./electron-log-mock'));
vi.mock('node:child_process', () => import('./child-process-mock'));

useServerProcessHarness();

/** How often the made-up server beats, as the real one does (`boot-progress.ts`). */
const BEAT_MS = 5_000;

const SILENT = /^DorkOS stopped responding while starting\./;
const TOO_LONG = new RegExp(
  `^DorkOS took over ${STARTUP_TIMEOUT_MS / 60_000} minutes to start, so it was stopped\\.`
);

/** Start a server with only the timers faked; the free-port probe is real I/O. */
async function startWithFakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { startServer } = await import('../server-process');
  const started = startServer();
  const child = await devChildAt(0);
  // Attached before the clock moves, so a rejection is never unhandled.
  const outcome = started.then(
    (port) => ({ port, error: null }),
    (error: Error) => ({ port: null, error })
  );
  return { started, child, outcome };
}

/** Beat like a booting server for `ms`, then stop. */
async function beatFor(child: MockServerProcess, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += BEAT_MS) {
    child.emitMessage({ type: 'booting' });
    await vi.advanceTimersByTimeAsync(BEAT_MS);
  }
}

/** The data update's heartbeat, every 5 s for `ms`. */
async function heartbeatsFor(child: MockServerProcess, ms: number): Promise<void> {
  for (let at = 0; at < ms; at += BEAT_MS) {
    await vi.advanceTimersByTimeAsync(BEAT_MS);
    child.emitMessage({ type: 'migration-heartbeat', elapsedMs: at + BEAT_MS });
  }
}

describe('startServer — a slow start', () => {
  it('keeps a fifteen-minute boot alive while it beats, then serves', async () => {
    const { started, child } = await startWithFakeTimers();

    await beatFor(child, 15 * 60_000);
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
    expect(child.killed).toBe(false);
  });

  it('gives up after ten minutes of silence, and not a moment before', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    await beatFor(child, 60_000);
    child.emitMessage({ type: 'booting' });
    await vi.advanceTimersByTimeAsync(STARTUP_SILENCE_MS - 1);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect((await failure).message).toMatch(SILENT);
    expect(child.killed).toBe(true);
  });

  it('logs the last step the server reported when it gives up', async () => {
    const { default: log } = await getLogMock();
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'booting', step: 'config loaded' });
    await vi.advanceTimersByTimeAsync(STARTUP_SILENCE_MS);

    expect((await failure).message).toMatch(SILENT);
    expect(log.warn).toHaveBeenCalledWith(
      `[server] Gave up after ${STARTUP_SILENCE_MS / 60_000} min of silence; last step: config loaded`
    );
  });

  it('stops at the overall cap even while the child keeps beating', async () => {
    const { child, outcome } = await startWithFakeTimers();

    await beatFor(child, STARTUP_TIMEOUT_MS);

    expect((await outcome).error?.message).toMatch(TOO_LONG);
    expect(child.killed).toBe(true);
  });
});

describe('startServer — a data update at startup', () => {
  it('waits out a fifteen-minute update that keeps reporting, then serves', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migration-step', step: 1, total: 4 });
    await heartbeatsFor(child, 15 * 60_000);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
    expect(child.killed).toBe(false);
  });

  it('keeps silence suspended through a beat that lands mid-update', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', total: 4 });
    await heartbeatsFor(child, 60_000);
    child.emitMessage({ type: 'booting', step: 'user data checked' });
    await heartbeatsFor(child, STARTUP_SILENCE_MS + 60_000);
    expect(child.killed).toBe(false);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
  });

  it('stops a worker update that goes quiet for a minute, killed hard, and says the data is unchanged', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migration-in-worker' });
    child.emitMessage({ type: 'migration-step', step: 2, total: 4 });
    await vi.advanceTimersByTimeAsync(MIGRATION_LIVENESS_MS - 1_000);
    child.emitMessage({ type: 'migration-heartbeat', elapsedMs: 59_000 });
    await vi.advanceTimersByTimeAsync(MIGRATION_LIVENESS_MS);

    const err = await failure;
    expect(err.message).toBe(
      'DorkOS stopped responding while updating your data. Your data is unchanged.'
    );
    expect(err).toMatchObject({
      name: 'DataUpdateFailedError',
      failure: { cause: 'stalled', step: 2, total: 4 },
    });
    // Killed hard, and gone before the start gives up: "Try again" starts clean.
    expect(child.hardKilled).toBe(true);
    const { startServer } = await import('../server-process');
    const again = startServer();
    const next = await devChildAt(1);
    next.emitReady();
    await expect(again).resolves.toBe(Number(next.env.DORKOS_PORT));
  });

  it('holds a main-thread update, which sends no heartbeats, only to the overall cap', async () => {
    const { child, outcome } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migration-step', step: 1, total: 4 });
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS - 1_000);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);

    expect((await outcome).error).toMatchObject({ failure: { cause: 'too-long' } });
  });

  it('quitting mid-update kills the server hard, without waiting out the shutdown grace', async () => {
    const { child, outcome } = await startWithFakeTimers();
    const { stopServer } = await import('../server-process');
    child.emitMessage({ type: 'migrating', total: 4 });

    await stopServer();

    expect(child.hardKilled).toBe(true);
    expect(child.sent).not.toContainEqual({ type: 'shutdown' });
    expect((await outcome).error).toBeTruthy();
  });

  it('quitting after the update finished asks the server to shut down, never kills it hard', async () => {
    const { started, child } = await startWithFakeTimers();
    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migration-in-worker' });
    child.emitMessage({ type: 'migrated' });
    child.emitReady();
    await started;
    const { stopServer } = await import('../server-process');

    const stopping = stopServer();
    await vi.advanceTimersByTimeAsync(10_000);
    await stopping;

    expect(child.sent).toContainEqual({ type: 'shutdown' });
    expect(child.hardKilled).toBe(false);
  });

  it('still stops at the overall cap mid-update, as an update that took too long', async () => {
    const { child, outcome } = await startWithFakeTimers();

    await beatFor(child, 2 * 60_000);
    child.emitMessage({ type: 'migrating', total: 4 });
    await heartbeatsFor(child, STARTUP_TIMEOUT_MS - 2 * 60_000);

    const { error } = await outcome;
    expect(error?.message).toMatch(TOO_LONG);
    expect(error).toMatchObject({ name: 'DataUpdateFailedError', failure: { cause: 'too-long' } });
    expect(child.killed).toBe(true);
  });

  it("fails with the server's own words and step when the update fails", async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({
      type: 'migration-failed',
      step: 2,
      total: 4,
      error: 'SQLITE_FULL: database or disk is full',
      changed: false,
    });

    const err = await failure;
    expect(err).toMatchObject({
      name: 'DataUpdateFailedError',
      failure: {
        cause: 'error',
        step: 2,
        total: 4,
        error: 'SQLITE_FULL: database or disk is full',
        changed: false,
      },
    });
  });

  it("passes on whether it is a new install's first start", async () => {
    const { started, child } = await startWithFakeTimers();
    const { onDataUpdate } = await import('../data-update/progress');
    const heard: unknown[] = [];
    const stop = onDataUpdate((event) => heard.push(event));

    child.emitMessage({ type: 'migrating', total: 4, firstBoot: true });
    child.emitMessage({ type: 'migrated' });
    child.emitReady();
    await started;
    stop();

    expect(heard[0]).toEqual({ kind: 'started', total: 4, firstBoot: true });
  });

  it('listens for silence again once the data is updated, failing in the step the start reached', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migration-in-worker' });
    child.emitMessage({ type: 'migration-step', step: 2, total: 4 });
    await heartbeatsFor(child, 10 * 60_000);
    child.emitMessage({ type: 'migrated' });
    child.emitMessage({ type: 'migration-step', step: 4, total: 4 });
    // No liveness window now: the server's own boot beats, as any start does.
    await beatFor(child, 5 * 60_000);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(STARTUP_SILENCE_MS);

    const err = await failure;
    expect(err.message).toMatch(SILENT);
    expect(err).toMatchObject({ failure: { cause: 'stalled', step: 4, total: 4, changed: true } });
    expect(child.killed).toBe(true);
  });

  it('is over only once the server is ready, after the boot steps that follow the data', async () => {
    const { started, child } = await startWithFakeTimers();
    const { isDataUpdateRunning } = await import('../data-update/progress');

    child.emitMessage({ type: 'migrating', total: 4 });
    child.emitMessage({ type: 'migrated' });
    child.emitMessage({ type: 'migration-step', step: 3, total: 4 });
    expect(isDataUpdateRunning()).toBe(true);
    child.emitReady();
    await started;

    expect(isDataUpdateRunning()).toBe(false);
  });
});
