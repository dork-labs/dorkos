import { beforeEach, describe, expect, it, vi } from 'vitest';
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
 * The check behind "Check for updates" in the page. Its answer and the card's
 * status events come from one updater, and it opens no native dialog.
 */

/** Boot a packaged app at 1.0.0 with a window. */
async function boot() {
  const { app, BrowserWindow, dialog, resetElectronMock } = await getElectronMock();
  resetElectronMock();
  app.isPackaged = true;
  app.getVersion = vi.fn(() => '1.0.0');
  const { autoUpdater, resetAutoUpdaterMock } = await getAutoUpdaterMock();
  resetAutoUpdaterMock();
  const { setupAutoUpdater, checkForUpdatesInApp } = await import('../../auto-updater');
  const win = new BrowserWindow({ width: 1200, height: 800 });
  setupAutoUpdater(() => win as unknown as Electron.BrowserWindow);
  vi.mocked(dialog.showMessageBox).mockClear();
  const statuses = () =>
    win.webContents.send.mock.calls
      .filter(([channel]: unknown[]) => channel === 'update:status')
      .map(([, status]: unknown[]) => status);
  return { app, autoUpdater, dialog, checkForUpdatesInApp, statuses };
}

type Updater = Awaited<ReturnType<typeof boot>>['autoUpdater'];

/** Make the next check answer the way electron-updater does: events, then a result. */
function answers(autoUpdater: Updater, version: string, isUpdateAvailable: boolean): void {
  autoUpdater.checkForUpdates = vi.fn(async () => {
    autoUpdater.emit('checking-for-update');
    const event = isUpdateAvailable ? 'update-available' : 'update-not-available';
    autoUpdater.emit(event, { version } as UpdateInfo);
    return { isUpdateAvailable, updateInfo: { version } };
  }) as unknown as Updater['checkForUpdates'];
}

/** Make the next check break: electron-updater emits `error` AND rejects. */
function breaks(autoUpdater: Updater, err: Error): void {
  autoUpdater.checkForUpdates = vi.fn(async () => {
    autoUpdater.emit('error', err);
    throw err;
  });
}

beforeEach(() => {
  vi.resetModules();
  clearUpdateCheckSwitches();
});

describe('checkForUpdatesInApp', () => {
  it('finds an update, tells the card, and opens no dialog', async () => {
    const { autoUpdater, checkForUpdatesInApp, dialog, statuses } = await boot();
    answers(autoUpdater, '1.1.0', true);

    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'downloading', version: '1.1.0' });

    expect(statuses()).toContainEqual({ state: 'available', version: '1.1.0' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('names the running version when nothing is newer', async () => {
    const { autoUpdater, checkForUpdatesInApp, dialog } = await boot();
    answers(autoUpdater, '1.0.0', false);

    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'up-to-date', version: '1.0.0' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('says a release without app files is not ready, and any other error did not finish', async () => {
    const { autoUpdater, checkForUpdatesInApp, dialog } = await boot();

    breaks(
      autoUpdater,
      Object.assign(new Error('no file'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' })
    );
    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'not-ready' });

    breaks(autoUpdater, new Error('offline'));
    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'failed' });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('answers from a download that is running or finished, without a second check', async () => {
    const { autoUpdater, checkForUpdatesInApp } = await boot();

    autoUpdater.emit('update-available', { version: '1.1.0' } as UpdateInfo);
    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'downloading', version: '1.1.0' });

    autoUpdater.emit('update-downloaded', { version: '1.1.0' } as UpdateDownloadedEvent);
    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'ready', version: '1.1.0' });

    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('keeps a stopped download named when the new check breaks too', async () => {
    const { autoUpdater, checkForUpdatesInApp, statuses } = await boot();
    autoUpdater.emit('update-available', { version: '1.1.0' } as UpdateInfo);
    autoUpdater.emit('error', new Error('connection reset'));

    breaks(autoUpdater, new Error('offline'));
    await checkForUpdatesInApp();

    expect(statuses().at(-1)).toEqual({ state: 'error', message: 'offline', version: '1.1.0' });
  });

  it('is off in a build run from source', async () => {
    const { app, autoUpdater, checkForUpdatesInApp } = await boot();
    app.isPackaged = false;

    expect(await checkForUpdatesInApp()).toEqual({ outcome: 'off' });
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });
});
