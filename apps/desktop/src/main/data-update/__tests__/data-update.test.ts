/**
 * The start-up window: when it appears (any start not ready at 800 ms), what a
 * failed update or start shows and does, and how a quit meets the update. Electron and its log
 * are the only doubles; the server's start is a function the test drives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The system's motion setting; a test asks for reduced motion here. */
const motion = vi.hoisted(() => ({ prefersReducedMotion: false }));
vi.mock('electron', async () => ({
  ...(await import('../../__tests__/electron-mock')),
  systemPreferences: { getAnimationSettings: () => motion },
}));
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
  motion.prefersReducedMotion = false;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('when the window appears', () => {
  it('opens only once the start has run for 800 ms, showing the update and its step', async () => {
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
    // A big backup must not hold up the page: it loads at normal priority.
    const { webContents, loadFile } = e.BrowserWindow.instances[0]!;
    expect(webContents.setBackgroundThrottling).toHaveBeenCalledExactlyOnceWith(false);
    expect(loadFile.mock.invocationCallOrder[0]).toBeLessThan(
      webContents.setBackgroundThrottling.mock.invocationCallOrder[0]!
    );
    expect(onWindowOpened).toHaveBeenCalledTimes(1);
    expect(await viewShown()).toMatchObject({
      state: 'running',
      kind: 'update',
      step: 2,
      total: 4,
    });

    calls[0]!.resolve();
    await expect(booting).resolves.toBe(true);
  });

  it('shows nothing for a start ready within 800 ms, update or not', async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });

    m.reportDataUpdate({ kind: 'boot-step', step: 3 });
    await vi.advanceTimersByTimeAsync(799);
    calls[0]!.resolve();
    await expect(booting).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(e.BrowserWindow.instances).toHaveLength(0);
  });

  it('opens for a slow start with no update, naming its step, and a quit asks nothing', async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });
    // The child's messages, as `server-readiness.ts` sends them.
    const watch = m.watchDataUpdate({ isCurrent: () => true, fail: vi.fn() });

    await vi.advanceTimersByTimeAsync(800);
    expect(await viewShown()).toMatchObject({ state: 'running', kind: 'start', step: null });
    watch.handle({ type: 'boot-step', name: 'check-chats' });
    expect(await viewShown()).toMatchObject({ kind: 'start', step: 3, total: null });
    await expect(m.confirmStoppingDataUpdate()).resolves.toBe(true);
    expect(e.dialog.showMessageBox).not.toHaveBeenCalled();

    calls[0]!.resolve();
    await expect(booting).resolves.toBe(true);
  });
});

describe('a failed start with no update', () => {
  it('ends on the failed screen once the window is open, in the server’s words', async () => {
    const { startServer, calls } = controlledStart();
    void m.startServerShowingUpdate({ startServer });
    const watch = m.watchDataUpdate({ isCurrent: () => true, fail: vi.fn() });
    await vi.advanceTimersByTimeAsync(800);
    watch.handle({ type: 'boot-step', name: 'start' });
    watch.handle({ type: 'boot-failed', name: 'start', error: 'port in use' });

    const exited = new Error('The server exited with code 1');
    calls[0]!.reject(watch.explain(exited) as Error);
    await vi.advanceTimersByTimeAsync(0);

    expect(await viewShown()).toMatchObject({
      state: 'failed',
      kind: 'start',
      step: 4,
      cause: 'error',
      error: 'port in use',
      changed: false,
    });
    expect(e.dialog.showErrorBox).not.toHaveBeenCalled();
    await invokeAsPage(DATA_UPDATE_COPY_DETAILS_CHANNEL);
    expect(vi.mocked(e.clipboard.writeText).mock.calls[0]![0]).toMatch(
      /^Couldn’t start DorkOS\.\nStarting DorkOS: port in use\n/
    );
  });

  it('throws its own error, for the usual box, when it fails before the window opens', async () => {
    const { startServer, calls } = controlledStart();
    const booting = m.startServerShowingUpdate({ startServer });
    const watch = m.watchDataUpdate({ isCurrent: () => true, fail: vi.fn() });
    const exited = new Error('The server exited with code 1');

    calls[0]!.reject(watch.explain(exited) as Error);

    await expect(booting).rejects.toBe(exited);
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
      m.showDataUpdate({ state: 'running', kind: 'update', openedAt: 0, step: null, total: null });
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
    m.showDataUpdate({ state: 'running', kind: 'update', openedAt: 0, step: null, total: null });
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

describe('giving way to the app window, once the window was on screen', () => {
  /** The window up on screen for `shownFor` ms when the app's window appears. */
  async function appWindowAppearsAfter(shownFor: number) {
    m.showDataUpdate({ state: 'running', kind: 'start', openedAt: 0, step: null, total: null });
    // The shared double has no fade or stacking; this window gets its own.
    const updateWindow = Object.assign(m.dataUpdateWindow() as unknown as MockBrowserWindow, {
      setOpacity: vi.fn<(opacity: number) => void>(),
      moveTop: vi.fn<() => void>(),
    });
    await updateWindow.emit('show');
    await vi.advanceTimersByTimeAsync(shownFor);
    const appWindow = new e.BrowserWindow();
    m.handOffDataUpdateWindow(appWindow as unknown as Electron.BrowserWindow);
    await appWindow.emit('show');
    return { updateWindow, appWindow };
  }

  it('stays until it has been up 400 ms, then fades out over 150 ms', async () => {
    const { updateWindow } = await appWindowAppearsAfter(100);
    expect(updateWindow.moveTop).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(m.DATA_UPDATE_MIN_SHOW_MS - 101);
    expect(updateWindow.setOpacity).not.toHaveBeenCalled();
    expect(updateWindow.destroy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(updateWindow.setOpacity).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(m.DATA_UPDATE_FADE_MS);
    expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
  });

  it('fades at once when it has been up 400 ms, dimming step by step, and goes once', async () => {
    const { updateWindow, appWindow } = await appWindowAppearsAfter(500);
    expect(updateWindow.setOpacity).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(m.DATA_UPDATE_FADE_MS - 1);
    expect(updateWindow.destroy).not.toHaveBeenCalled();
    const opacities = updateWindow.setOpacity.mock.calls.map(([o]) => o);
    expect(opacities).toEqual([...opacities].sort((a, b) => b - a));

    await vi.advanceTimersByTimeAsync(1);
    await appWindow.emit('closed');
    expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
    expect(m.dataUpdateWindow()).toBeNull();
  });

  it('swaps at once, with no fade, when the system asks for reduced motion', async () => {
    motion.prefersReducedMotion = true;
    const { updateWindow } = await appWindowAppearsAfter(500);
    expect(updateWindow.setOpacity).not.toHaveBeenCalled();
    expect(updateWindow.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('a failed update', () => {
  const failure = {
    kind: 'update' as const,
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

  it('keeps a failure that comes before 800 ms on screen once 800 ms pass, with Try again', async () => {
    const { startServer, calls } = controlledStart();
    void m.startServerShowingUpdate({ startServer });

    await vi.advanceTimersByTimeAsync(100);
    calls[0]!.reject(new m.DataUpdateFailedError(failure));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await viewShown()).toMatchObject({ state: 'failed', ...failure });
    await invokeAsPage(DATA_UPDATE_TRY_AGAIN_CHANNEL);
    await vi.advanceTimersByTimeAsync(0);
    expect(startServer).toHaveBeenCalledTimes(2);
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
      'Couldn’t update your data.\n' +
        'Step 2 of 4 (Updating): SQLITE_FULL: database or disk is full\n' +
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
