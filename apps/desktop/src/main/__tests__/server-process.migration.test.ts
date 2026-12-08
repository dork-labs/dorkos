/**
 * A long data update at startup: the supervisor waits it out up to its own cap,
 * then holds the rest of boot to the normal window again.
 */
import { describe, it, expect, vi } from 'vitest';
import { MIGRATION_TIMEOUT_MS, SERVER_READY_PARENT_TIMEOUT_MS } from '../../shared/boot-timeouts';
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

describe('startServer — a data update at startup', () => {
  it('waits out a ten-minute update and then serves', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', pending: 3 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
    expect(child.killed).toBe(false);
  });

  it('gives up at the cap, kills the child and says the data is unchanged', async () => {
    const { started, child } = await startWithFakeTimers();
    // Attached before the clock moves, so the rejection is never unhandled.
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', pending: 3 });
    await vi.advanceTimersByTimeAsync(MIGRATION_TIMEOUT_MS);

    expect((await failure).message).toMatch(
      /^Updating your data took over 30 minutes, so DorkOS stopped\. Your data is unchanged\./
    );
    expect(child.killed).toBe(true);
  });

  it('holds the rest of boot to the normal window once the update ends', async () => {
    const { started, child } = await startWithFakeTimers();
    // Attached before the clock moves, so the rejection is never unhandled.
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', pending: 1 });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    child.emitMessage({ type: 'migrated' });
    await vi.advanceTimersByTimeAsync(SERVER_READY_PARENT_TIMEOUT_MS);

    expect((await failure).message).toMatch(/did not start in time/i);
    expect(child.killed).toBe(true);
  });
});
