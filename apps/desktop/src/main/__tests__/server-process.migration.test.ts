/**
 * A long data update at startup: the supervisor waits it out while it keeps
 * reporting, stops it when it goes quiet or runs past its cap, then holds the
 * rest of boot to the normal window again.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MIGRATION_LIVENESS_MS,
  MIGRATION_TIMEOUT_MS,
  SERVER_READY_PARENT_TIMEOUT_MS,
} from '../../shared/boot-timeouts';
import { devChildAt, startupError, useServerProcessHarness } from './server-process.fixtures';

vi.mock('electron', () => import('./electron-mock'));
vi.mock('electron-log', () => import('./electron-log-mock'));
vi.mock('node:child_process', () => import('./child-process-mock'));

useServerProcessHarness();

/** Start a server with only the timers faked; the free-port probe is real I/O. */
async function startWithFakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { startServer } = await import('../server-process');
  const started = startServer();
  const child = await devChildAt(0);
  return { started, child };
}

/** The server's heartbeat, every 5 s for `ms`. */
async function heartbeatsFor(child: Awaited<ReturnType<typeof devChildAt>>, ms: number) {
  for (let at = 0; at < ms; at += 5_000) {
    await vi.advanceTimersByTimeAsync(5_000);
    child.emitMessage({ type: 'migration-heartbeat', elapsedMs: at + 5_000 });
  }
}

describe('startServer — a data update at startup', () => {
  it('waits out a ten-minute update that keeps reporting, then serves', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', total: 3 });
    child.emitMessage({ type: 'migration-step', step: 1, total: 3 });
    await heartbeatsFor(child, 10 * 60_000);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
    expect(child.killed).toBe(false);
  });

  it('stops an update that goes quiet for a minute, and says the data is unchanged', async () => {
    const { started, child } = await startWithFakeTimers();
    // Attached before the clock moves, so the rejection is never unhandled.
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 3 });
    child.emitMessage({ type: 'migration-step', step: 2, total: 3 });
    await vi.advanceTimersByTimeAsync(MIGRATION_LIVENESS_MS - 1_000);
    child.emitMessage({ type: 'migration-heartbeat', elapsedMs: 59_000 });
    await vi.advanceTimersByTimeAsync(MIGRATION_LIVENESS_MS);

    const err = await failure;
    expect(err.message).toBe(
      'DorkOS stopped responding while updating your data. Your data is unchanged.'
    );
    expect(err).toMatchObject({
      name: 'DataUpdateFailedError',
      failure: { cause: 'stalled', step: 2, total: 3 },
    });
    expect(child.killed).toBe(true);
  });

  it('stops an update at the two-hour cap, heartbeats or not', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 3 });
    await heartbeatsFor(child, MIGRATION_TIMEOUT_MS);

    const err = await failure;
    expect(err.message).toBe(
      'Updating your data took over 2 hours, so DorkOS stopped. Your data is unchanged.'
    );
    expect(err).toMatchObject({ failure: { cause: 'too-long' } });
    expect(child.killed).toBe(true);
  });

  it("fails with the server's own words and step when the update fails", async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 5 });
    child.emitMessage({
      type: 'migration-failed',
      step: 3,
      total: 5,
      error: 'SQLITE_FULL: database or disk is full',
    });

    const err = await failure;
    expect(err).toMatchObject({
      name: 'DataUpdateFailedError',
      failure: { cause: 'error', step: 3, total: 5, error: 'SQLITE_FULL: database or disk is full' },
    });
  });

  it("passes on whether it is a new install's first start", async () => {
    const { started, child } = await startWithFakeTimers();
    const { onDataUpdate } = await import('../data-update/progress');
    const heard: unknown[] = [];
    const stop = onDataUpdate((event) => heard.push(event));

    child.emitMessage({ type: 'migrating', total: 244, firstBoot: true });
    child.emitMessage({ type: 'migrated' });
    child.emitReady();
    await started;
    stop();

    expect(heard[0]).toEqual({ kind: 'started', total: 244, firstBoot: true });
  });

  it('holds the rest of boot to the normal window once the update ends', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', total: 1 });
    await heartbeatsFor(child, 5 * 60_000);
    child.emitMessage({ type: 'migrated' });
    await vi.advanceTimersByTimeAsync(SERVER_READY_PARENT_TIMEOUT_MS);

    expect((await failure).message).toMatch(/did not start in time/i);
    expect(child.killed).toBe(true);
  });
});
