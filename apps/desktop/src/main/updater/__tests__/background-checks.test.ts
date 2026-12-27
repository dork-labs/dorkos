import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearUpdateCheckSwitches, getElectronMock } from '../../__tests__/auto-updater.fixtures';
import type { UpdaterActivity } from '../background-checks';

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));
vi.mock('node:child_process', () => import('../../__tests__/child-process-mock'));

/** How soon the app notices a release, and how often it may ask. */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Start the checks and hand back the check spy and the doors that trigger one. */
async function start(activity: () => UpdaterActivity = () => 'idle') {
  const { app, powerMonitor } = await getElectronMock();
  const { startBackgroundChecks } = await import('../background-checks');
  const check = vi.fn();
  startBackgroundChecks(check, activity);
  expect(check).toHaveBeenCalledTimes(1);
  check.mockClear();
  return {
    check,
    focus: () => app.emit('browser-window-focus'),
    wake: () => powerMonitor.emit('resume'),
  };
}

beforeEach(async () => {
  vi.resetModules();
  clearUpdateCheckSwitches();
  const childProcess = await import('node:child_process');
  (childProcess as unknown as typeof import('../../__tests__/child-process-mock')).resetChildProcessMock(); // prettier-ignore
  (await getElectronMock()).resetElectronMock();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('startBackgroundChecks', () => {
  it('checks every half hour', async () => {
    const { check } = await start();
    vi.advanceTimersByTime(2 * HOUR);
    expect(check).toHaveBeenCalledTimes(4);
  });

  it('checks when the app is focused, but never within 15 minutes of the last check', async () => {
    const { check, focus } = await start();

    vi.advanceTimersByTime(14 * MINUTE);
    await focus();
    expect(check).not.toHaveBeenCalled();

    vi.advanceTimersByTime(MINUTE);
    await focus();
    await focus();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('checks a moment after the computer wakes', async () => {
    const { check, wake } = await start();
    // Asleep: the clock moved and no timer ran.
    vi.setSystemTime(Date.now() + 8 * HOUR);
    await wake();
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10 * 1000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('starts nothing while an update downloads or the app is restarting for one', async () => {
    const { check } = await start(() => 'busy');
    vi.advanceTimersByTime(8 * HOUR);
    expect(check).not.toHaveBeenCalled();
  });

  it('keeps the slow pace while an update waits, and leaves it to the timer', async () => {
    const { check, focus, wake } = await start(() => 'staged');
    vi.advanceTimersByTime(4 * HOUR - MINUTE);
    vi.setSystemTime(Date.now() + 8 * HOUR);
    await focus();
    await wake();
    vi.advanceTimersByTime(30 * 1000);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MINUTE);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
