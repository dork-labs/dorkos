import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LOG_DIRECTORY } from './electron-log-mock';
import { describeLogLocation } from '../log-location';

vi.mock('electron', () => import('./electron-mock'));
// `index.ts` logs, and the dialogs it builds quote the log directory
// (`log-location.ts`). Unmocked, that reaches the REAL electron-log, whose
// `require('electron')` is CJS and so never sees the mock above: it falls back
// to its own Node resolver, which is PLATFORM-BRANCHED — `~/Library/Logs/<app>`
// on macOS and `<userData>/logs` everywhere else. That made this suite pass on
// a developer's Mac and fail on a Linux runner, and wrote a real log file into
// the developer's home on every run.
vi.mock('electron-log', () => import('./electron-log-mock'));
// Windows are stubbed, but `isWebLink` is kept real: the `open-external` tests
// below assert that the bridge enforces the shell's actual outbound policy, and
// a hand-written copy of it here would keep passing after the real one changed.
vi.mock('../window-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../window-manager')>()),
  createWindow: vi.fn(),
  makeRendererUrlAccessor: vi.fn(() => () => undefined),
}));
vi.mock('../window-state', () => ({ watchDisplayChanges: vi.fn() }));
// The page bridge owns a real HTTP server and Electron session. Its transport
// and packaged proofs cover those; this suite isolates root boot orchestration.
vi.mock('../local-browser', () => ({
  startLocalBrowserBridge: vi.fn(async () => ({ close: vi.fn(async () => undefined) })),
}));
vi.mock('../server-process', () => ({
  startServer: vi.fn(async () => 4242),
  stopServer: vi.fn(async () => undefined),
  getServerPort: vi.fn(() => 4242),
  signInWindowSession: vi.fn(async () => 'signed-in'),
}));
vi.mock('../menu', () => ({ setupMenu: vi.fn(), setupDockMenu: vi.fn() }));
vi.mock('../about', () => ({ setupAboutPanel: vi.fn() }));
vi.mock('../auto-updater', () => ({
  setupAutoUpdater: vi.fn(),
  prepareUpdateRestart: vi.fn(async () => false),
  restartToUpdate: vi.fn(async () => undefined),
  retryUpdateDownload: vi.fn(),
  getLastUpdateStatus: vi.fn(() => null),
  isRestartingToUpdate: vi.fn(() => false),
  consumeUpdateRestart: vi.fn(() => false),
  recordUpdateInstallIntent: vi.fn(),
}));
vi.mock('../tray', () => ({
  setupTray: vi.fn(),
  setTrayActivity: vi.fn(),
  hasTray: vi.fn(() => true),
}));
// The real watcher opens a socket to a server that does not exist here; its own
// suite covers the wire format.
vi.mock('../agent-activity', () => ({
  watchAgentActivity: vi.fn(() => ({ stop: vi.fn() })),
  getActiveAgentCount: vi.fn(() => 0),
}));
vi.mock('../background-notice', () => ({
  announceBackgroundRunning: vi.fn(async () => undefined),
}));
// Silent by default (the guard's own suite covers when it speaks up); the
// tests below drive it to both answers to pin its place in the sequence.
vi.mock('../install-location', () => ({
  offerMoveToApplications: vi.fn(async () => false),
}));

/**
 * `vi.mock('electron', factory)` memoizes its result for the whole test
 * file — `vi.resetModules()` re-evaluates `../index` fresh per test, but it
 * does not re-invoke the mock factory. Fetching the mock state through the
 * `'electron'` specifier (rather than importing `./electron-mock` directly)
 * guarantees the same singleton the source modules resolve to.
 */
async function getElectronMock() {
  const electron = await import('electron');
  return electron as unknown as typeof import('./electron-mock');
}

describe('single-instance lock (A1)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('quits immediately and never starts the server when the lock is denied', async () => {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => false);

    const serverProcess = await import('../server-process');
    // `vi.resetModules()` re-evaluates `../index`; it does NOT clear a module
    // mock's call log, which accumulates for the whole file. Without this the
    // assertion below is really "no test before me started the server", which
    // holds only while this test happens to run first — it reds immediately
    // under `--sequence.shuffle`. Cleared here so the claim is about what THIS
    // import did.
    vi.mocked(serverProcess.startServer).mockClear();

    await import('../index');

    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(serverProcess.startServer).not.toHaveBeenCalled();
  });

  it('restores a minimized window and focuses it when a second instance launches', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const mockWindow = new BrowserWindow({ width: 1200, height: 800 });
    mockWindow.isMinimized = vi.fn(() => true);
    vi.mocked(windowManager.createWindow).mockReturnValue(
      mockWindow as unknown as Electron.BrowserWindow
    );

    await import('../index');
    await app.emit('ready');
    await app.emit('second-instance');

    expect(mockWindow.restore).toHaveBeenCalledTimes(1);
    expect(mockWindow.focus).toHaveBeenCalledTimes(1);
  });

  it('logs rather than failing silently when there is no window and no server port yet (DOR-564)', async () => {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    vi.mocked(windowManager.createWindow).mockReset();
    const serverProcess = await import('../server-process');
    vi.mocked(serverProcess.getServerPort).mockReturnValue(null);
    // Fetched through the 'electron-log' specifier, not a direct import of
    // './electron-log-mock' — see getElectronMock's doc comment above for
    // why: only the aliased specifier is guaranteed to be the same singleton
    // '../index' resolves to after vi.resetModules().
    const { resetLogMock, default: log } =
      (await import('electron-log')) as unknown as typeof import('./electron-log-mock');
    resetLogMock();

    await import('../index');
    // A second-instance launch during a slow start: no tracked window yet,
    // and the server has no port to serve from.
    await app.emit('second-instance');

    expect(windowManager.createWindow).not.toHaveBeenCalled();
    expect(vi.mocked(log.info)).toHaveBeenCalledWith(expect.stringContaining('showMainWindow'));

    // This mock is memoized for the whole file (see getElectronMock's doc
    // comment) — restore its default so later tests don't inherit "no port".
    vi.mocked(serverProcess.getServerPort).mockReturnValue(4242);
  });
});

describe('debugging switches at launch', () => {
  const originalArgv = process.argv;

  beforeEach(async () => {
    vi.resetModules();
    const { app, mockUserDataPath, resetElectronMock, setMockExePath } = await getElectronMock();
    resetElectronMock();
    setMockExePath(`${mockUserDataPath()}/Fixture.app/Contents/MacOS/DorkOS`);
    app.isPackaged = true;
  });

  afterEach(() => {
    process.argv = originalArgv;
  });

  /** Import `../index` as a launch with `argv`, and report what it started. */
  async function launch(
    argv: string[],
    win?: InstanceType<typeof import('./electron-mock').BrowserWindow>
  ) {
    const electron = await getElectronMock();
    const serverProcess = await import('../server-process');
    const windowManager = await import('../window-manager');
    const window = win ?? new electron.BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(serverProcess.startServer).mockClear();
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(window as unknown as Electron.BrowserWindow);
    vi.mocked(electron.app.on).mockClear();
    process.argv = argv;
    await import('../index');
    await electron.app.emit('ready');
    return { ...electron, serverProcess, windowManager };
  }

  it('a packaged app exits non-zero on a debugging switch, before anything starts', async () => {
    const { app } = await getElectronMock();

    const { serverProcess, windowManager } = await launch([
      '/Applications/DorkOS.app/Contents/MacOS/DorkOS',
      '--remote-debugging-port=0',
    ]);

    expect(app.exit).toHaveBeenCalledWith(1);
    expect(app.commandLine.removeSwitch).toHaveBeenCalledWith('remote-debugging-port');
    expect(app.commandLine.removeSwitch.mock.invocationCallOrder.at(-1)).toBeLessThan(
      app.exit.mock.invocationCallOrder[0]!
    );
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(vi.mocked(app.on).mock.calls).toEqual([]);
    expect(serverProcess.startServer).not.toHaveBeenCalled();
    expect(windowManager.createWindow).not.toHaveBeenCalled();
  });

  it('a second instance carrying debugging switches only brings the window forward', async () => {
    const { app, BrowserWindow } = await getElectronMock();
    const win = new BrowserWindow({ width: 1200, height: 800 });

    const { serverProcess } = await launch(['/Applications/DorkOS.app/Contents/MacOS/DorkOS'], win);

    await app.emit('second-instance', {}, [
      '/Applications/DorkOS.app/Contents/MacOS/DorkOS',
      '--remote-debugging-port=0',
      '--inspect',
      '--js-flags=--inspect',
    ]);

    expect(win.focus).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).not.toHaveBeenCalled();
    expect(app.commandLine.appendSwitch).not.toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
    expect(app.relaunch).not.toHaveBeenCalled();
    expect(serverProcess.startServer).toHaveBeenCalledTimes(1);
  });
});

describe('dorkos:// deep links (D2) and the pending-navigation handoff (D3)', () => {
  // `../index` only registers the `open-url` listener when
  // `process.platform === 'darwin'` (it is a macOS-only Electron event), and it
  // decides that at import time. Without pinning the platform these tests emit
  // `open-url` at a listener that was never registered, so every assertion
  // about it reads zero calls.
  //
  // That made the four of them pass on a developer Mac and fail everywhere
  // else. Nothing caught it, because until DOR-544 no CI job ran the tests —
  // the first CI run of this suite, on ubuntu-latest, was also the first time
  // anyone saw them red. The sibling block below pins `win32` for the argv
  // delivery path for the same reason.
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  /** Look up the handler `../index` registered for `ipcMain.handle(channel, ...)`. */
  async function getHandler(channel: string) {
    const { ipcMain } = await getElectronMock();
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([ch]) => ch === channel);
    if (!call) throw new Error(`no ipcMain.handle registered for "${channel}"`);
    return call[1] as (event: Electron.IpcMainInvokeEvent) => unknown;
  }

  it('a cold-start open-url (before any window) queues the path; it is delivered once the window is ready', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');

    // Electron can deliver `open-url` before 'ready' on a cold-start deep
    // link — no window or server exists yet, so this must not throw and
    // must not attempt an immediate send.
    const preventDefault = vi.fn();
    await app.emit('open-url', { preventDefault }, 'dorkos://agents');
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).not.toHaveBeenCalled();

    // The window is created once the app finishes starting up.
    await app.emit('ready');

    // The renderer's on-mount pull picks up the path that was queued
    // before it existed. Read-once: a second pull returns null.
    const handler = await getHandler('get-pending-navigate');
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      '/agents'
    );
    expect(
      handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)
    ).toBeNull();
  });

  it('ignores get-pending-navigate from a sender that is not the tracked main window', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');
    await app.emit('ready');

    // Queue a path (the renderer hasn't marked readiness yet, so it queues).
    await app.emit('open-url', { preventDefault: vi.fn() }, 'dorkos://agents');

    const handler = await getHandler('get-pending-navigate');
    // A stray webContents (devtools, a future auxiliary window) must not
    // mark readiness or steal the pending path.
    expect(handler({ sender: { id: 9999 } } as unknown as Electron.IpcMainInvokeEvent)).toBeNull();
    // The tracked window's renderer still drains the queued path.
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      '/agents'
    );
  });
});

describe('Windows/Linux deep links (argv delivery)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  /** Look up the handler `../index` registered for `ipcMain.handle(channel, ...)`. */
  async function getHandler(channel: string) {
    const { ipcMain } = await getElectronMock();
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([ch]) => ch === channel);
    if (!call) throw new Error(`no ipcMain.handle registered for "${channel}"`);
    return call[1] as (event: Electron.IpcMainInvokeEvent) => unknown;
  }

  it('a warm second-instance carrying a dorkos:// arg routes the deep link', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');
    await app.emit('ready');

    // Renderer marks itself ready (as the client hook does on mount) so the
    // deep link takes the hot path rather than queuing.
    const handler = await getHandler('get-pending-navigate');
    handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent);

    // Windows/Linux hand the second instance's command line to this event.
    await app.emit('second-instance', {}, [
      'C:\\Program Files\\DorkOS\\DorkOS.exe',
      'dorkos://session?id=7',
    ]);

    expect(win.webContents.send).toHaveBeenCalledWith('navigate', '/session?id=7');
  });
});

describe('update IPC handlers', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  /** Look up the handler `../index` registered for `ipcMain.on(channel, ...)`. */
  async function getOnHandler(channel: string): Promise<(...args: unknown[]) => unknown> {
    const { ipcMain } = await getElectronMock();
    const call = vi.mocked(ipcMain.on).mock.calls.find(([ch]) => ch === channel);
    if (!call) throw new Error(`no ipcMain.on registered for "${channel}"`);
    return call[1] as (...args: unknown[]) => unknown;
  }

  /** Look up the handler `../index` registered for `ipcMain.handle(channel, ...)`. */
  async function getInvokeHandler(
    channel: string
  ): Promise<(event: Electron.IpcMainInvokeEvent) => unknown> {
    const { ipcMain } = await getElectronMock();
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([ch]) => ch === channel);
    if (!call) throw new Error(`no ipcMain.handle registered for "${channel}"`);
    return call[1] as (event: Electron.IpcMainInvokeEvent) => unknown;
  }

  /** The renderer origin these cases treat as DorkOS's own page. */
  const OWN_URL = 'http://localhost:4242/';

  /**
   * An IPC event from a frame at `url`. `subframe` makes the sender a frame
   * inside the page rather than the page itself; `origin` is the frame's real
   * security origin, `"null"` for a document served with a CSP sandbox.
   */
  function ipcEventFrom(url: string, { subframe = false, origin = new URL(url).origin } = {}) {
    const mainFrame = { url: OWN_URL };
    const senderFrame = subframe ? { url } : Object.assign(mainFrame, { url, origin });
    return { senderFrame, sender: { mainFrame } } as unknown as Electron.IpcMainEvent;
  }

  /** Boot `../index` with the renderer at {@link OWN_URL} and return one `ipcMain.on` handler. */
  async function bootUpdateHandler(channel: 'update:restart' | 'update:retry') {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);
    const windowManager = await import('../window-manager');
    vi.mocked(windowManager.makeRendererUrlAccessor).mockReturnValue(() => OWN_URL);

    const autoUpdater = await import('../auto-updater');
    vi.mocked(autoUpdater.restartToUpdate).mockClear();
    vi.mocked(autoUpdater.retryUpdateDownload).mockClear();
    await import('../index');

    const handler = (await getOnHandler(channel)) as (event: Electron.IpcMainEvent) => void;
    const action =
      channel === 'update:restart' ? autoUpdater.restartToUpdate : autoUpdater.retryUpdateDownload;
    return { handler, action };
  }

  describe.each(['update:restart', 'update:retry'] as const)(
    '%s answers only DorkOS’s own page',
    (channel) => {
      it('acts for the main frame of our own page', async () => {
        const { handler, action } = await bootUpdateHandler(channel);

        handler(ipcEventFrom(OWN_URL));

        expect(action).toHaveBeenCalledTimes(1);
      });

      it('ignores a subframe, even one at our own origin', async () => {
        // A subframe's event carries the main frame's URL in sender.getURL();
        // only senderFrame tells them apart.
        const { handler, action } = await bootUpdateHandler(channel);

        handler(ipcEventFrom(OWN_URL, { subframe: true }));

        expect(action).not.toHaveBeenCalled();
      });

      it('ignores a page at a foreign origin, or a sandboxed one at our own URL', async () => {
        const { handler, action } = await bootUpdateHandler(channel);

        handler(ipcEventFrom('https://example.test/'));
        handler(ipcEventFrom(OWN_URL, { origin: 'null' }));

        expect(action).not.toHaveBeenCalled();
      });
    }
  );

  it('get-update-status replays the last status to the tracked renderer, and rejects a stray sender', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    const autoUpdater = await import('../auto-updater');
    vi.mocked(autoUpdater.getLastUpdateStatus).mockReturnValue({
      state: 'downloaded',
      version: '2.0.0',
    });

    await import('../index');
    await app.emit('ready');

    const handler = await getInvokeHandler('get-update-status');

    // The tracked renderer recovers the downloaded status on mount.
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toEqual({
      state: 'downloaded',
      version: '2.0.0',
    });
    // A stray webContents (devtools, an auxiliary window) gets nothing.
    expect(handler({ sender: { id: 9999 } } as unknown as Electron.IpcMainInvokeEvent)).toBeNull();
  });

  it('get-fullscreen-state answers about the calling window (DOR-563)', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');
    await app.emit('ready');

    const handler = await getInvokeHandler('get-fullscreen-state');

    // A renderer that mounts after the window already entered fullscreen
    // (a reload, or a remount) recovers the current state on request rather
    // than waiting for the next enter/leave transition.
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      false
    );
    win.setFullScreen(true);
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      true
    );
    // A sender with no owning window (already destroyed, or none tracked) is
    // reported as not fullscreen rather than throwing.
    expect(handler({ sender: { id: 9999 } } as unknown as Electron.IpcMainInvokeEvent)).toBe(false);
  });

  it('get-focus-state answers about the calling window (DOR-254)', async () => {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');
    await app.emit('ready');

    const handler = await getInvokeHandler('get-focus-state');

    // A renderer that mounts (or reloads) after the window already lost
    // focus recovers the current state on request rather than waiting for
    // the next focus/blur transition.
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      true
    );
    win.blur();
    expect(handler({ sender: win.webContents } as unknown as Electron.IpcMainInvokeEvent)).toBe(
      false
    );
    // A sender with no owning window (already destroyed, or none tracked) is
    // reported as unfocused rather than throwing.
    expect(handler({ sender: { id: 9999 } } as unknown as Electron.IpcMainInvokeEvent)).toBe(false);
  });
});

describe('keeping DorkOS running in the background (DOR-538)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  /** Boot the app with one tracked window and hand it back. */
  async function boot(): Promise<{
    app: Awaited<ReturnType<typeof getElectronMock>>['app'];
    win: Awaited<ReturnType<typeof getElectronMock>>['BrowserWindow']['prototype'];
  }> {
    const { app, BrowserWindow, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const windowManager = await import('../window-manager');
    const win = new BrowserWindow({ width: 1200, height: 800 });
    vi.mocked(windowManager.createWindow)
      .mockReset()
      .mockReturnValue(win as unknown as Electron.BrowserWindow);

    await import('../index');
    await app.emit('ready');
    return { app, win };
  }

  it('does not quit when the last window closes — there is a tray to come back from', async () => {
    const tray = await import('../tray');
    vi.mocked(tray.hasTray).mockReturnValue(true);
    const notice = await import('../background-notice');
    const { app } = await boot();

    await app.emit('window-all-closed');

    expect(app.quit).not.toHaveBeenCalled();
    expect(notice.announceBackgroundRunning).toHaveBeenCalledTimes(1);
  });

  it('stays silent when quitAndInstall closes the windows on its way to an update restart', async () => {
    // quitAndInstall() "will close all application windows first, and
    // automatically call app.quit() after all windows have been closed" — so
    // this event fires on the update path exactly as if a person had closed
    // the last window. Left unguarded it showed "DorkOS is still running", with
    // a Quit button, mid-update, and burnt the one-time notice for good.
    const autoUpdater = await import('../auto-updater');
    vi.mocked(autoUpdater.isRestartingToUpdate).mockReturnValue(true);
    const tray = await import('../tray');
    vi.mocked(tray.hasTray).mockReturnValue(true);
    const notice = await import('../background-notice');
    vi.mocked(notice.announceBackgroundRunning).mockClear();
    const { app } = await boot();

    await app.emit('window-all-closed');

    expect(notice.announceBackgroundRunning).not.toHaveBeenCalled();
    // No quit either: quitAndInstall's own app.quit() is what finishes this.
    expect(app.quit).not.toHaveBeenCalled();
    vi.mocked(autoUpdater.isRestartingToUpdate).mockReturnValue(false);
  });
});

describe('the open-external bridge', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  /** Invoke the `open-external` handler `../index` registered. */
  async function openExternal(url: unknown): Promise<boolean> {
    const { ipcMain } = await getElectronMock();
    const call = vi.mocked(ipcMain.handle).mock.calls.find(([ch]) => ch === 'open-external');
    if (!call) throw new Error('no ipcMain.handle registered for "open-external"');
    const handler = call[1] as (event: unknown, url: unknown) => Promise<boolean>;
    return handler({}, url);
  }

  async function loadShell(): Promise<void> {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);
    await import('../index');
  }

  it("hands the app's own address to the system browser", async () => {
    await loadShell();
    const { shell } = await getElectronMock();

    // The case the bridge exists for. `window.open` at this URL is claimed by
    // the window-open handler and becomes a second cockpit window, so Settings
    // → Server's "open in your browser" would not leave the app without it.
    const opened = await openExternal('http://localhost:4242');

    expect(shell.openExternal).toHaveBeenCalledWith('http://localhost:4242');
    expect(opened).toBe(true);
  });

  it('refuses anything the shell would not open from a link, and SAYS it refused', async () => {
    await loadShell();
    const { shell } = await getElectronMock();

    // The answer is the load-bearing part (DOR-547). This used to resolve
    // `void` either way, so the renderer could not tell a dropped `mailto:`
    // from an opened `https:` — it reported the link as opened and the person
    // watched a click do nothing. The renderer's link seam turns a `false`
    // into a message; there is nothing it can do with an indistinguishable
    // `undefined`.
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'dorkos://agents',
      'mailto:someone@example.com',
      'tel:+15551234567',
      'HTTP://dorkos.ai',
      '',
      42,
      null,
      undefined,
    ]) {
      expect(await openExternal(url), String(url)).toBe(false);
    }

    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe('wrong-home guard (ready sequence)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('offers to move out of the wrong home before the server is started', async () => {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();

    const guard = await import('../install-location');
    const serverProcess = await import('../server-process');
    vi.mocked(guard.offerMoveToApplications).mockClear().mockResolvedValueOnce(false);
    vi.mocked(serverProcess.startServer).mockClear();

    await import('../index');
    await app.emit('ready');

    // Order, not merely presence. A move relaunches the app: with the server
    // already forked, the dying process leaves a child holding the port and
    // the ~/.dork store that the relaunched instance immediately wants.
    const [offered] = vi.mocked(guard.offerMoveToApplications).mock.invocationCallOrder;
    const [started] = vi.mocked(serverProcess.startServer).mock.invocationCallOrder;
    expect(offered).toBeLessThan(started);
  });

  it('starts nothing when the app is relaunching from its new home', async () => {
    const { app, resetElectronMock } = await getElectronMock();
    resetElectronMock();

    const guard = await import('../install-location');
    const serverProcess = await import('../server-process');
    const windowManager = await import('../window-manager');
    vi.mocked(guard.offerMoveToApplications).mockClear().mockResolvedValueOnce(true);
    vi.mocked(serverProcess.startServer).mockClear();
    vi.mocked(windowManager.createWindow).mockClear();

    await import('../index');
    await app.emit('ready');

    expect(serverProcess.startServer).not.toHaveBeenCalled();
    expect(windowManager.createWindow).not.toHaveBeenCalled();
  });
});

describe('server start failure', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('shows an error dialog and quits instead of sitting windowless when startServer rejects', async () => {
    const { app, dialog, resetElectronMock } = await getElectronMock();
    resetElectronMock();
    app.requestSingleInstanceLock = vi.fn(() => true);

    const serverProcess = await import('../server-process');
    vi.mocked(serverProcess.startServer).mockRejectedValueOnce(new Error('utility process exited'));
    const { startLocalBrowserBridge } = await import('../local-browser');
    vi.mocked(startLocalBrowserBridge).mockClear();

    const windowManager = await import('../window-manager');
    vi.mocked(windowManager.createWindow).mockClear();

    await import('../index');
    await app.emit('ready');

    expect(dialog.showErrorBox).toHaveBeenCalledTimes(1);
    const [title, message] = vi.mocked(dialog.showErrorBox).mock.calls[0];
    expect(title).toMatch(/couldn't start/i);
    expect(message).toContain('utility process exited');
    // An opaque failure gets the generic advice, because trying again really
    // may work and the log really is where to look.
    expect(message).toMatch(/try restarting the app/i);
    // The invariant, not a spelling of it: the dialog names the log folder that
    // exists on the machine reading it. This line used to assert
    // `/Library\/Logs/` — the macOS answer and only the macOS answer — which
    // passed on a developer's Mac and failed on the Linux runner the moment
    // the message became platform-aware, where it correctly read
    // `/home/runner/.config/@dorkos/desktop/logs`.
    expect(message).toContain(describeLogLocation());
    // ...and that really is the mocked transport's directory, so this asserts
    // a value rather than agreeing with itself.
    expect(describeLogLocation()).toBe(LOG_DIRECTORY);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(startLocalBrowserBridge).toHaveBeenCalledTimes(1);
    const bridge = await vi.mocked(startLocalBrowserBridge).mock.results[0].value;
    expect(bridge.close).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bridge.close).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(serverProcess.startServer).mock.invocationCallOrder.at(-1)!
    );
    expect(vi.mocked(bridge.close).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(app.quit).mock.invocationCallOrder[0]
    );
    // No window, no menu/updater setup — the app must not proceed past the
    // failed server start into a half-initialized, windowless state.
    expect(windowManager.createWindow).not.toHaveBeenCalled();
  });
});
