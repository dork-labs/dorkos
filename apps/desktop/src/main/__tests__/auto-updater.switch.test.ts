import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  clearUpdateCheckSwitches,
  getAutoUpdaterMock,
  getElectronMock,
  loginShellAnswers,
} from './auto-updater.fixtures';

vi.mock('electron', () => import('./electron-mock'));
vi.mock('electron-updater', () => import('./electron-updater-mock'));
vi.mock('electron-log', () => import('./electron-log-mock'));
vi.mock('node:child_process', () => import('./child-process-mock'));

/**
 * The updater's off switch (DOR-5052): `DORKOS_UPDATE_CHECK_DISABLED`, or a
 * kill switch, stops the checks the app makes on its own, whether the app was
 * started with it or only the person's login shell exports it.
 */

/** Make the login shell answer with `vars` exported, NUL-separated as `env -0` prints. */
async function loginShellExports(vars: string[]): Promise<void> {
  const childProcess = await import('node:child_process');
  const mock = childProcess as unknown as typeof import('./child-process-mock');
  mock.setLoginShell(mock.shellOutput('PATH=/opt/homebrew/bin:/usr/bin', ...vars));
}

/** An hour later, wake the computer and focus the app: both would check. */
async function comeBackLater(): Promise<void> {
  const { app, powerMonitor } = await getElectronMock();
  vi.useFakeTimers({ now: Date.now() + 60 * 60 * 1000, toFake: ['Date', 'setTimeout'] });
  await powerMonitor.emit('resume');
  vi.runAllTimers();
  await app.emit('browser-window-focus');
  vi.useRealTimers();
}

/** Set up a packaged app's updater and say whether it checked on its own. */
async function startUpdater(): Promise<{ checked: boolean; scheduled: boolean }> {
  const { app, resetElectronMock } = await getElectronMock();
  resetElectronMock();
  app.isPackaged = true;
  const { autoUpdater, resetAutoUpdaterMock } = await getAutoUpdaterMock();
  resetAutoUpdaterMock();
  const { setupAutoUpdater } = await import('../auto-updater');
  setupAutoUpdater(() => null);
  await loginShellAnswers();
  await comeBackLater();
  return {
    checked: vi.mocked(autoUpdater.checkForUpdatesAndNotify).mock.calls.length > 0,
    scheduled: vi.mocked(setInterval).mock.calls.length > 0,
  };
}

beforeEach(async () => {
  vi.resetModules();
  clearUpdateCheckSwitches();
  vi.spyOn(global, 'setInterval').mockReturnValue({ unref: vi.fn() } as unknown as NodeJS.Timeout);
  const childProcess = await import('node:child_process');
  const mock = childProcess as unknown as typeof import('./child-process-mock');
  mock.resetChildProcessMock();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('the desktop updater off switch', () => {
  it('checks at launch and on a timer when no switch is on', async () => {
    await loginShellExports([]);
    expect(await startUpdater()).toEqual({ checked: true, scheduled: true });
  });

  it.each([
    ['DORKOS_UPDATE_CHECK_DISABLED', '1'],
    ['DORKOS_UPDATE_CHECK_DISABLED', 'true'],
    ['DO_NOT_TRACK', '1'],
    ['DORKOS_TELEMETRY_DISABLED', '1'],
  ])('makes no check of its own when the app starts with %s=%s', async (name, value) => {
    vi.stubEnv(name, value);
    await loginShellExports([]);
    expect(await startUpdater()).toEqual({ checked: false, scheduled: false });
  });

  it.each(['DORKOS_UPDATE_CHECK_DISABLED=1', 'DO_NOT_TRACK=1'])(
    'makes no check of its own when only the login shell exports %s',
    async (exported) => {
      vi.stubEnv(exported.split('=')[0]!, undefined);
      await loginShellExports([exported]);
      expect(await startUpdater()).toEqual({ checked: false, scheduled: false });
    }
  );

  it.each([
    ['LANG=en', 1],
    ['DORKOS_UPDATE_CHECK_DISABLED=1', 0],
    ['DO_NOT_TRACK=1', 0],
    ['DORKOS_TELEMETRY_DISABLED=1', 0],
  ])('makes no check until a slow login shell answers, then obeys %s', async (line, checks) => {
    vi.stubEnv(line.split('=')[0]!, undefined);
    const childProcess = await import('node:child_process');
    const mock = childProcess as unknown as typeof import('./child-process-mock');
    mock.setLoginShell(null);
    expect(await startUpdater()).toEqual({ checked: false, scheduled: false });

    mock.loginShells[0]!.answer(mock.shellOutput('PATH=/usr/bin', line));
    await loginShellAnswers();
    const { autoUpdater } = await getAutoUpdaterMock();
    expect(autoUpdater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(checks);
  });

  it('reads a switch set to 0 as off', async () => {
    vi.stubEnv('DORKOS_UPDATE_CHECK_DISABLED', '0');
    await loginShellExports([]);
    expect(await startUpdater()).toEqual({ checked: true, scheduled: true });
  });

  it('still checks when a person picks Check for Updates', async () => {
    vi.stubEnv('DORKOS_UPDATE_CHECK_DISABLED', '1');
    await loginShellExports([]);
    await startUpdater();
    const { autoUpdater } = await getAutoUpdaterMock();
    const { checkForUpdatesInteractive } = await import('../auto-updater');

    checkForUpdatesInteractive();

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});
