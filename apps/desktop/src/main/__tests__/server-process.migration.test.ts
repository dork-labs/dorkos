/**
 * A slow start on a big install: the supervisor waits while the child keeps
 * talking, gives up on silence, and holds every start to one overall cap. A data
 * update blocks the child, so it suspends the silence window but not the cap.
 */
import { describe, it, expect, vi } from 'vitest';
import { STARTUP_SILENCE_MS, STARTUP_TIMEOUT_MS } from '../../shared/boot-timeouts';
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
  it('suspends the silence window through a fifteen-minute update, then serves', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', pending: 3 });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
    expect(child.killed).toBe(false);
  });

  it('keeps silence suspended through a beat that lands mid-update', async () => {
    const { started, child } = await startWithFakeTimers();

    child.emitMessage({ type: 'migrating', pending: 2 });
    await vi.advanceTimersByTimeAsync(60_000);
    child.emitMessage({ type: 'booting', step: 'user data checked' });
    await vi.advanceTimersByTimeAsync(STARTUP_SILENCE_MS + 60_000);
    expect(child.killed).toBe(false);
    child.emitMessage({ type: 'migrated' });
    child.emitReady();

    await expect(started).resolves.toBe(Number(child.env.DORKOS_PORT));
  });

  it('still stops at the overall cap mid-update', async () => {
    const { child, outcome } = await startWithFakeTimers();

    await beatFor(child, 2 * 60_000);
    child.emitMessage({ type: 'migrating', pending: 3 });
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS - 2 * 60_000);

    expect((await outcome).error?.message).toMatch(TOO_LONG);
    expect(child.killed).toBe(true);
  });

  it('listens for silence again once the update ends', async () => {
    const { started, child } = await startWithFakeTimers();
    const failure = startupError(started);

    child.emitMessage({ type: 'migrating', pending: 1 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    child.emitMessage({ type: 'migrated' });
    await vi.advanceTimersByTimeAsync(STARTUP_SILENCE_MS);

    expect((await failure).message).toMatch(SILENT);
    expect(child.killed).toBe(true);
  });
});
