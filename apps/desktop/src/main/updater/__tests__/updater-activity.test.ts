import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateDownloadedEvent, UpdateInfo } from 'electron-updater';
import {
  clearUpdateCheckSwitches,
  getAutoUpdaterMock,
  getElectronMock,
} from '../../__tests__/auto-updater.fixtures';

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-updater', () => import('../../__tests__/electron-updater-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));
vi.mock('node:child_process', () => import('../../__tests__/child-process-mock'));

/**
 * When the real updater's own events let a background check run. A check over a
 * staged update stages the whole app again, so getting this wrong costs a full
 * copy of the app each time.
 */

const HOUR = 60 * 60 * 1000;
const V = { version: '1.1.0' };

/** Boot a packaged app and hand back the updater and its background-check spy. */
async function boot() {
  const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
  resetElectronMock();
  app.isPackaged = true;
  app.getVersion = vi.fn(() => '1.0.0');
  const { autoUpdater, resetAutoUpdaterMock } = await getAutoUpdaterMock();
  resetAutoUpdaterMock();
  const updater = await import('../../auto-updater');
  const win = new BrowserWindow({ width: 1200, height: 800 });
  updater.setupAutoUpdater(() => win as unknown as Electron.BrowserWindow);
  // The first check waits for the login shell's answer.
  await vi.advanceTimersByTimeAsync(0);
  const check = vi.mocked(autoUpdater.checkForUpdatesAndNotify);
  expect(check).toHaveBeenCalledTimes(1);
  check.mockClear();
  const find = () => {
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('update-available', V as UpdateInfo);
  };
  const stage = () => {
    find();
    autoUpdater.emit('update-downloaded', V as UpdateDownloadedEvent);
  };
  return { autoUpdater, updater, check, find, stage };
}

beforeEach(() => {
  vi.resetModules();
  clearUpdateCheckSwitches();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('background checks around a real update', () => {
  it('checks nothing while downloading, and again soon after the download breaks', async () => {
    const { autoUpdater, check, find } = await boot();
    find();
    vi.advanceTimersByTime(5 * HOUR);
    expect(check).not.toHaveBeenCalled();

    autoUpdater.emit('error', new Error('connection reset'));
    vi.advanceTimersByTime(HOUR);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('keeps the slow pace after the installer refuses a staged update', async () => {
    const { autoUpdater, check, stage } = await boot();
    stage();
    autoUpdater.emit('error', new Error('code signature did not pass validation'));

    vi.advanceTimersByTime(3 * HOUR);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(HOUR);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('checks again soon when a check breaks over a staged update, to bring the card back', async () => {
    const { autoUpdater, check, stage } = await boot();
    stage();
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('error', new Error('offline'));

    vi.advanceTimersByTime(HOUR);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('is not stuck when a second check finds the version already staged', async () => {
    const { check, find, stage } = await boot();
    stage();
    // The app menu's check joins the staging: no second `update-downloaded`.
    find();

    vi.advanceTimersByTime(4 * HOUR);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('checks nothing while a restart for an update is being prepared', async () => {
    const { updater, check, stage } = await boot();
    const { dialog } = await getElectronMock();
    const { armQuitGuard } = await import('../../quit-guard');
    armQuitGuard({
      countActiveAgents: () => 1,
      getWindow: () => null,
      shutdown: async () => undefined,
      consumeUpdateRestart: updater.consumeUpdateRestart,
      recordUpdateInstallIntent: updater.recordUpdateInstallIntent,
    });
    // The person has not answered "agents are still working" yet.
    dialog.showMessageBox = vi.fn(() => new Promise<never>(() => {}));
    stage();
    void updater.restartToUpdate();

    vi.advanceTimersByTime(8 * HOUR);
    expect(check).not.toHaveBeenCalled();
  });
});
