/**
 * The "Updating your data" window at start-up: when it appears, what a failed
 * update shows and does, and how a quit meets the update. Electron and its log
 * are the only doubles; the server's start is a function the test drives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));

import {
  DATA_UPDATE_COPY_DETAILS_CHANNEL,
  DATA_UPDATE_GET_VIEW_CHANNEL,
  DATA_UPDATE_TRY_AGAIN_CHANNEL,
  type DataUpdateView,
} from '../../../shared/data-update-page';
import type { MockBrowserWindow } from '../../__tests__/electron-mock';

/** Fresh copies of the modules under test: each holds its window and handlers. */
async function load() {
  vi.resetModules();
  return {
    ...(await import('../../quit-guard')),
    ...(await import('../progress')),
    ...(await import('../index')),
    ...(await import('../window')),
    ...(await import('../watch')),
  };
}

let m: Awaited<ReturnType<typeof load>>;

/**
 * The electron double the modules under test see: fetched through the mocked
 * specifier, because `vi.resetModules()` leaves a direct import of the double
 * pointing at another copy.
 */
let e: typeof import('../../__tests__/electron-mock');

/** A server start the test settles by hand. */
function controlledStart() {
  const calls: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  const startServer = vi.fn(
    () => new Promise<void>((resolve, reject) => calls.push({ resolve, reject }))
  );
  return { startServer, calls };
}

/** Call the window's handler on `channel` as its own page's main frame would. */
async function invokeAsPage(channel: string): Promise<unknown> {
  const win = m.dataUpdateWindow() as unknown as MockBrowserWindow;
  const handler = vi
    .mocked(e.ipcMain.handle)
    .mock.calls.filter(([name]) => name === channel)
    .at(-1)![1] as (event: unknown) => unknown;
  const sender = win.webContents as unknown as { mainFrame: unknown };
  sender.mainFrame ??= {};
  return handler({ sender, senderFrame: sender.mainFrame });
}

/** What the window's page is given to show. */
const viewShown = () => invokeAsPage(DATA_UPDATE_GET_VIEW_CHANNEL) as Promise<DataUpdateView>;

beforeEach(async () => {
  m = await load();
  e = (await import('electron')) as unknown as typeof e;
  e.resetElectronMock();
  e.BrowserWindow.instances.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('when the window appears', () => {
  it('opens only once an update has run for 800 ms, showing its step', async () => {
    const { startServer, calls } = controlledStart();
    const onWindowOpened = vi.fn();
    const booting = m.startServerShowingUpdate({ startServer, onWindowOpened });

    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    m.reportDataUpdate({ kind: 'step', step: 2, total: 4 });
    await vi.advanceTimersByTimeAsync(799);
    expect(e.BrowserWindow.instances).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(e.BrowserWindow.instances).toHaveLength(1);
    expect(e.BrowserWindow.instances[0]!.options).toMatchObject({
      width: 480,
      height: 340,
      frame: false,
      resizable: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(onWindowOpened).toHaveBeenCalledTimes(1);
    expect(await viewShown()).toMatchObject({ state: 'running', step: 2, total: 4 });

    calls[0]!.resolve();
    await expect(booting).resolves.toBe(true);
  });

  it("never opens for a new install's first start, however long it runs", async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });

    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: true });
    m.reportDataUpdate({ kind: 'step', step: 2, total: 4 });
    await vi.advanceTimersByTimeAsync(60_000);
    m.reportDataUpdate({ kind: 'finished' });
    calls[0]!.resolve();

    await expect(booting).resolves.toBe(true);
    expect(e.BrowserWindow.instances).toHaveLength(0);
  });

  it('shows nothing when the data is updated sooner, however long the start after it', async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });

    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    await vi.advanceTimersByTimeAsync(500);
    m.reportDataUpdate({ kind: 'updated' });
    m.reportDataUpdate({ kind: 'step', step: 3, total: 4 });
    await vi.advanceTimersByTimeAsync(60_000);
    m.reportDataUpdate({ kind: 'finished' });
    calls[0]!.resolve();

    await expect(booting).resolves.toBe(true);
    expect(e.BrowserWindow.instances).toHaveLength(0);
  });
});

describe('when the server is ready', () => {
  it("goes the moment the app's window appears, without asking", async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });
    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    await vi.advanceTimersByTimeAsync(800);
    m.reportDataUpdate({ kind: 'finished' });
    calls[0]!.resolve();
    await booting;
    const updateWindow = m.dataUpdateWindow() as unknown as MockBrowserWindow;
    const appWindow = new e.BrowserWindow();

    m.handOffDataUpdateWindow(appWindow as unknown as Electron.BrowserWindow);
    expect(updateWindow.destroy).not.toHaveBeenCalled();
    await appWindow.emit('show');

    expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
    expect(m.dataUpdateWindow()).toBeNull();
    expect(e.app.quit).not.toHaveBeenCalled();
  });

  it("goes when the app's window fails to load or closes, instead of staying forever", async () => {
    for (const fail of [
      (w: MockBrowserWindow) => w.webContents.emit('did-fail-load', {}, -2, 'FAILED', 'x', true),
      (w: MockBrowserWindow) => w.emit('closed'),
    ]) {
      m.showDataUpdate({ state: 'running', openedAt: 0, step: null, total: null });
      const updateWindow = m.dataUpdateWindow() as unknown as MockBrowserWindow;
      const appWindow = new e.BrowserWindow();
      m.handOffDataUpdateWindow(appWindow as unknown as Electron.BrowserWindow);

      await fail(appWindow);

      expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
      expect(m.dataUpdateWindow()).toBeNull();
    }
  });

  it('waits for an open quit question before it goes, so the sheet keeps its window', async () => {
    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    m.showDataUpdate({ state: 'running', openedAt: 0, step: null, total: null });
    const updateWindow = m.dataUpdateWindow() as unknown as MockBrowserWindow;
    let answer: (value: { response: number; checkboxChecked: boolean }) => void = () => {};
    e.dialog.showMessageBox = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const asking = m.confirmStoppingDataUpdate();

    m.reportDataUpdate({ kind: 'finished' });
    const appWindow = new e.BrowserWindow();
    m.handOffDataUpdateWindow(appWindow as unknown as Electron.BrowserWindow);
    await appWindow.emit('show');
    expect(updateWindow.destroy).not.toHaveBeenCalled();

    answer({ response: 0, checkboxChecked: false });
    await asking;
    expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('a failed update', () => {
  const failure = {
    cause: 'error' as const,
    step: 2,
    total: 4,
    error: 'SQLITE_FULL: database or disk is full',
    changed: false,
  };

  it('ends on the failed screen, not the error box, and Try again starts over there', async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });

    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    m.reportDataUpdate({ kind: 'failed', failure });
    calls[0]!.reject(new m.DataUpdateFailedError(failure));
    await vi.advanceTimersByTimeAsync(0);

    expect(await viewShown()).toMatchObject({ state: 'failed', ...failure });
    expect(e.dialog.showErrorBox).not.toHaveBeenCalled();

    await invokeAsPage(DATA_UPDATE_TRY_AGAIN_CHANNEL);
    await vi.advanceTimersByTimeAsync(0);
    expect(startServer).toHaveBeenCalledTimes(2);
    expect(await viewShown()).toMatchObject({ state: 'running', step: null, total: null });

    calls[1]!.resolve();
    await expect(booting).resolves.toBe(true);
    expect(e.BrowserWindow.instances).toHaveLength(1);
  });

  it('shows the first line of a long error, and copies all of it', async () => {
    const { startServer, calls } = controlledStart();
    void m.startServerShowingUpdate({ startServer });
    const error =
      'SqliteError: no such column: agent_id\n    at Database.prepare (made-up.js:1:1)\n    at run (made-up.js:2:2)';
    calls[0]!.reject(new m.DataUpdateFailedError({ ...failure, error }));
    await vi.advanceTimersByTimeAsync(0);

    // The window is handed the whole error; the page shows its first line.
    expect(await viewShown()).toMatchObject({ state: 'failed', error });
    await invokeAsPage(DATA_UPDATE_COPY_DETAILS_CHANNEL);
    expect(vi.mocked(e.clipboard.writeText).mock.calls[0]![0]).toContain('at run (made-up.js:2:2)');
  });

  it('copies the error, the step, the migration it stopped in and the app version', async () => {
    const { startServer, calls } = controlledStart();
    void m.startServerShowingUpdate({ startServer });
    // The child's messages, as `server-readiness.ts` sends them.
    const watch = m.watchDataUpdate({
      isCurrent: () => true,
      fail: (err) => calls[0]!.reject(err),
    });
    watch.handle({ type: 'migrating', total: 4, firstBoot: false });
    watch.handle({ type: 'migration-step', step: 2, total: 4 });
    await vi.advanceTimersByTimeAsync(800);
    expect(await viewShown()).not.toHaveProperty('migration');
    const migration = { index: 12, total: 40, tag: '0042_agent_ids' };
    watch.handle({ type: 'migration-failed', ...failure, migration });
    await vi.advanceTimersByTimeAsync(0);

    await invokeAsPage(DATA_UPDATE_COPY_DETAILS_CHANNEL);

    expect(e.clipboard.writeText).toHaveBeenCalledWith(
      "Couldn't update your data.\n" +
        'Step 2 of 4 (Updating your data): SQLITE_FULL: database or disk is full\n' +
        'Migration 12 of 40 (0042_agent_ids)\n' +
        `DorkOS ${e.app.getVersion()}`
    );
  });

  it('copies no migration line when the stop came outside one', async () => {
    const { startServer, calls } = controlledStart();
    void m.startServerShowingUpdate({ startServer });
    calls[0]!.reject(new m.DataUpdateFailedError({ ...failure, step: 1 }));
    await vi.advanceTimersByTimeAsync(0);

    await invokeAsPage(DATA_UPDATE_COPY_DETAILS_CHANNEL);

    expect(vi.mocked(e.clipboard.writeText).mock.calls[0]![0]).not.toContain('Migration');
  });
});

describe('quitting while the update runs', () => {
  /** An update running with its window open, and the real quit guard armed. */
  async function updatingWithWindow() {
    const shutdown = vi.fn(async () => undefined);
    m.armQuitGuard({
      countActiveAgents: () => 0,
      getWindow: () => null,
      shutdown,
      consumeUpdateRestart: () => false,
      recordUpdateInstallIntent: vi.fn(),
      confirmStoppingDataUpdate: m.confirmStoppingDataUpdate,
    });
    void m.startServerShowingUpdate({ startServer: controlledStart().startServer });
    m.reportDataUpdate({ kind: 'started', total: 4, firstBoot: false });
    await vi.advanceTimersByTimeAsync(800);
    return { shutdown, win: m.dataUpdateWindow() as unknown as MockBrowserWindow };
  }

  /** Answer the quit question with `response` and run a quit (Cmd+Q, tray, or the close below). */
  async function quitAnswering(response: number) {
    e.dialog.showMessageBox = vi.fn(() => Promise.resolve({ response, checkboxChecked: false }));
    await e.app.emit('before-quit', { preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
  }

  it('closing the window asks to quit instead of closing', async () => {
    const { win } = await updatingWithWindow();
    const preventDefault = vi.fn();

    await win.emit('close', { preventDefault });

    expect(preventDefault).toHaveBeenCalled();
    expect(e.app.quit).toHaveBeenCalledTimes(1);
  });

  it('asks on the window, and Keep updating keeps it running', async () => {
    const { shutdown, win } = await updatingWithWindow();

    await quitAnswering(0);

    expect(e.dialog.showMessageBox).toHaveBeenCalledWith(win, {
      type: 'question',
      title: 'Quit while updating?',
      message: 'Quit while updating?',
      detail: 'Nothing is lost, but the update starts over next time.',
      buttons: ['Keep updating', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    expect(shutdown).not.toHaveBeenCalled();
    expect(e.app.quit).not.toHaveBeenCalled();
  });

  it('asks nothing once the data is updated: a quit then starts nothing over', async () => {
    const { shutdown } = await updatingWithWindow();
    m.reportDataUpdate({ kind: 'updated' });

    await quitAnswering(0);

    expect(e.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('Quit anyway stops the server, then quits', async () => {
    const { shutdown } = await updatingWithWindow();

    await quitAnswering(1);

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(e.app.quit).toHaveBeenCalledTimes(1);
    expect(shutdown.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(e.app.quit).mock.invocationCallOrder[0]!
    );
  });
});
