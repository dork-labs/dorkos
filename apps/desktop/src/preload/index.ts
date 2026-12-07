import { contextBridge, ipcRenderer } from 'electron';
// Type-only import — erased at build time, so the preload bundle never pulls
// in the main process's `electron-updater` dependency. The `update:status`
// channel string is duplicated below rather than imported as a value for the
// same reason.
import type { UpdateStatus } from '../main/auto-updater';
import type { AdminActionResult } from '../main/admin';
import type { CaptureAppViewResult } from '../main/capture';
import type { CertificateFilePickResult } from '../main/certificate-file-picker';
import type { TerminalCommandResult } from '../main/terminal-command/state';
import type { HeartbeatReport } from '../main/renderer-health';
import type { ClosedTab, StartupMode, WindowTabs } from '../main/tab-session';
import type { GuestPageState as LocalBrowserPageState } from '../main/local-browser/page-events';
import type { GuestShortcut as LocalBrowserShortcut } from '../main/local-browser/page-keys';
import type { StepUpWindowOutcome } from '../shared/step-up-page';

/**
 * IPC channel for "Confirm it's you" (mirrors `STEP_UP_CONFIRM_CHANNEL` in
 * `shared/step-up-page.ts`). Duplicated, not imported: the step-up window's
 * preload uses the same module, and a value both preloads import would be
 * split into a shared chunk a sandboxed preload cannot load.
 */
const STEP_UP_CONFIRM_CHANNEL = 'step-up:confirm';

/** IPC channel the main process pushes {@link UpdateStatus} events on (mirrors `UPDATE_STATUS_CHANNEL` in auto-updater.ts). */
const UPDATE_STATUS_CHANNEL = 'update:status';

/** IPC channel `Cmd/Ctrl+W` arrives on (mirrors `CLOSE_TAB_CHANNEL` in close-tab.ts). */
const CLOSE_TAB_CHANNEL = 'close-tab';

/** IPC channel the answer to {@link CLOSE_TAB_CHANNEL} goes back on (mirrors `CLOSE_TAB_ACK_CHANNEL` in close-tab.ts). */
const CLOSE_TAB_ACK_CHANNEL = 'close-tab:ack';

/** IPC channel this renderer claims `Cmd/Ctrl+W` on (mirrors `CLOSE_TAB_SUBSCRIBE_CHANNEL` in close-tab.ts). */
const CLOSE_TAB_SUBSCRIBE_CHANNEL = 'close-tab:subscribe';

/** IPC channel this renderer gives `Cmd/Ctrl+W` back on (mirrors `CLOSE_TAB_UNSUBSCRIBE_CHANNEL` in close-tab.ts). */
const CLOSE_TAB_UNSUBSCRIBE_CHANNEL = 'close-tab:unsubscribe';

/** IPC channel "Restart Server" goes out on (mirrors `RESTART_SERVER_CHANNEL` in main/admin/index.ts). */
const RESTART_SERVER_CHANNEL = 'admin:restart-server';

/** IPC channel "Reset All Data" goes out on (mirrors `RESET_ALL_DATA_CHANNEL` in main/admin/index.ts). */
const RESET_ALL_DATA_CHANNEL = 'admin:reset-all-data';

/** IPC channel "Capture app" goes out on (mirrors `CAPTURE_APP_VIEW_CHANNEL` in main/capture/index.ts). */
const CAPTURE_APP_VIEW_CHANNEL = 'capture:app-view';
/** IPC channel Settings' certificate "Choose…" goes out on (mirrors `main/certificate-file-picker.ts`). */
const CHOOSE_CERTIFICATE_FILE_CHANNEL = 'company-certificates:choose-file';
/** IPC channels Settings' Terminal command goes out on (mirror `main/terminal-command/index.ts`). */
const TERMINAL_COMMAND_STATUS_CHANNEL = 'terminal-command:status';
const TERMINAL_COMMAND_INSTALL_CHANNEL = 'terminal-command:install';
const TERMINAL_COMMAND_REMOVE_CHANNEL = 'terminal-command:remove';

/** IPC channels for a guest page's loads and failures (mirror `main/local-browser/index.ts`). */
const LOCAL_BROWSER_PAGE_CHANNEL = 'local-browser:page';
const LOCAL_BROWSER_PAGE_CHANGED_CHANNEL = 'local-browser:page-changed';
const LOCAL_BROWSER_SHORTCUT_CHANNEL = 'local-browser:shortcut';

/** IPC channel a mounted renderer reports itself alive on (mirrors `ALIVE_CHANNEL` in renderer-health/index.ts). */
const ALIVE_CHANNEL = 'renderer:alive';

/** IPC channel the recovery page's "Try Again" goes out on (mirrors `TRY_AGAIN_CHANNEL` in renderer-health/index.ts). */
const TRY_AGAIN_CHANNEL = 'renderer:try-again';

/** IPC channel the recovery page's "Reset and Relaunch" goes out on (mirrors `RESET_CHANNEL` in renderer-health/index.ts). */
const RESET_CHANNEL = 'renderer:reset-and-relaunch';

/** IPC channel the recovery page's "Save Diagnostic Report" goes out on (mirrors `DIAGNOSTICS_CHANNEL` in renderer-health/index.ts). */
const DIAGNOSTICS_CHANNEL = 'renderer:save-diagnostics';

/** IPC channel the main process says whether it is restarting the server on (mirrors `SERVER_RESTARTING_CHANNEL` in main/server-stopped/index.ts). */
const SERVER_RESTARTING_CHANNEL = 'server:restarting';

/** IPC channel the "DorkOS stopped" page's "Restart DorkOS" goes out on (mirrors `RESTART_AFTER_STOP_CHANNEL` in main/server-stopped/index.ts). */
const RESTART_AFTER_STOP_CHANNEL = 'server-stopped:restart';

/** IPC channel the main process pushes fullscreen state on (mirrors `FULLSCREEN_CHANGE_CHANNEL` in main/fullscreen/index.ts). */
const FULLSCREEN_CHANGE_CHANNEL = 'window:fullscreen-changed';

/** IPC channel this renderer asks its window's fullscreen state on (mirrors `GET_FULLSCREEN_STATE_CHANNEL` in main/fullscreen/index.ts). */
const GET_FULLSCREEN_STATE_CHANNEL = 'get-fullscreen-state';

/** IPC channel a bug report asks for the shell's own log on (mirrors `SHELL_LOG_EXCERPT_CHANNEL` in main/shell-log-excerpt/index.ts). */
const SHELL_LOG_EXCERPT_CHANNEL = 'shell:log-excerpt';

/** IPC channel the main process pushes focus state on (mirrors `FOCUS_CHANGE_CHANNEL` in main/window-focus/index.ts). */
const FOCUS_CHANGE_CHANNEL = 'window:focus-changed';

/** IPC channel this renderer asks its window's focus state on (mirrors `GET_FOCUS_STATE_CHANNEL` in main/window-focus/index.ts). */
const GET_FOCUS_STATE_CHANNEL = 'get-focus-state';

/** Tab-session channels (mirror the `TAB_SESSION_*` constants in main/tab-session/index.ts). */
const TAB_SESSION_INITIAL_CHANNEL = 'tab-session:initial';
const TAB_SESSION_SAVE_CHANNEL = 'tab-session:save';
const TAB_SESSION_CLOSED_CHANNEL = 'tab-session:closed';
const TAB_SESSION_REOPEN_CHANNEL = 'tab-session:reopen';
const TAB_SESSION_RECENT_CHANNEL = 'tab-session:recently-closed';
const TAB_SESSION_RECENT_CHANGED_CHANNEL = 'tab-session:recently-closed-changed';
const TAB_SESSION_GET_STARTUP_CHANNEL = 'tab-session:get-startup';
const TAB_SESSION_SET_STARTUP_CHANNEL = 'tab-session:set-startup';

/**
 * How many live `onCloseTab` subscriptions this renderer holds.
 *
 * Counted here rather than in the main process so main sees exactly one
 * subscribe and one unsubscribe per renderer, however many times the client
 * mounts and unmounts its handler.
 */
let closeTabSubscriptions = 0;

/**
 * Preload script — runs in a privileged context before the renderer loads.
 *
 * Exposes a minimal API to the renderer via contextBridge.
 * Never expose raw ipcRenderer — only specific invoke/sendSync calls.
 */
contextBridge.exposeInMainWorld('electronAPI', {
  /**
   * Get the port the Express server is listening on (synchronous), or `null`
   * when it is not serving — during startup, after a crash, between restarts.
   * The main process answers with exactly what `getServerPort()` in
   * `server-process.ts` holds, so `null` is a normal answer and every caller
   * must handle it.
   */
  getServerPort: (): number | null => ipcRenderer.sendSync('get-server-port'),
  /**
   * The person proof the window's own sign-in got (DOR-3330), or `null`: sent
   * beside the session cookie, so the person at the desktop app is never asked
   * for a password. The main process answers only a page of the app itself.
   */
  getPersonProof: (): string | null => ipcRenderer.sendSync('get-person-proof'),
  /**
   * The sharing card's per-launch key (ADR 261122-133041), or `null`: sent
   * with the first-run card's report so the render counts. The main process
   * answers only the main frame of a page of the app itself.
   */
  getSharingCardKey: (): Promise<string | null> => ipcRenderer.invoke('get-sharing-card-key'),
  /**
   * Report that this page really came up — the renderer half of the shell's
   * renderer supervision (`renderer-health/index.ts`).
   *
   * **Call it exactly where the app decides it has booted**, which in the
   * cockpit is the boot sentinel's `done()` in `apps/client/index.html`. Two
   * definitions of "the app is up" would eventually disagree, and the one that
   * decides whether the shell reloads the window has to be the strict one.
   *
   * Silence past the shell's deadline starts a recovery ladder that ends in a
   * static recovery page, so this is not optional decoration: a renderer that
   * paints and never calls this will be reloaded, then cache-cleared, then
   * relaunched.
   *
   * It carries `performance.timeOrigin` because the shell has to know WHICH
   * page is reporting. A reload does not stop the page it discarded from
   * finishing an in-flight heartbeat, and the shell counted that as the new
   * page coming up (DOR-2034).
   */
  reportAlive: (): void =>
    ipcRenderer.send(ALIVE_CHANNEL, {
      timeOrigin: performance.timeOrigin,
    } satisfies HeartbeatReport),
  /**
   * Reload the app from the recovery page, resetting the shell's failure
   * count.
   *
   * The three recovery calls answer **only** the shell's own recovery page —
   * the main process refuses them from any other document, including the
   * cockpit. They restart the app and wipe stored state, and the cockpit runs
   * third-party extension code that must not be able to reach either.
   */
  retryRenderer: (): Promise<void> => ipcRenderer.invoke(TRY_AGAIN_CHANNEL),
  /**
   * Clear the window's caches and local storage, then relaunch the app. See
   * {@link retryRenderer} for who may call this.
   */
  resetAndRelaunch: (): Promise<void> => ipcRenderer.invoke(RESET_CHANNEL),
  /**
   * Write a diagnostic archive to the Desktop and reveal it. See
   * {@link retryRenderer} for who may call this.
   */
  saveDiagnosticReport: (): Promise<void> => ipcRenderer.invoke(DIAGNOSTICS_CHANNEL),
  /**
   * Restart the DorkOS server, for Settings → Advanced → Danger zone (DOR-542).
   *
   * The desktop replacement for `POST /api/admin/restart`, which the server
   * refuses here: it restarts by re-execing itself, and inside this app there is
   * nothing to re-exec into. The main process stops and respawns its own child
   * and then puts this window on the new port, so a successful restart usually
   * ends with the page reloading rather than with this promise being read.
   *
   * Never rejects: a failure comes back as `{ ok: false, message }`, in words
   * meant for the person who clicked. It also does not need a live server, which
   * is what makes it the way back from a restart that failed.
   */
  restartServer: (): Promise<AdminActionResult> => ipcRenderer.invoke(RESTART_SERVER_CHANNEL),
  /**
   * Delete everything DorkOS has stored and bring the server back on an empty
   * data directory — Settings → Advanced → Danger zone's "Reset all data".
   *
   * The deletion happens between the stop and the start, and is abandoned (with
   * nothing deleted) if another DorkOS holds the data directory at that moment.
   * Same no-reject contract as {@link restartServer}.
   */
  resetAllData: (): Promise<AdminActionResult> => ipcRenderer.invoke(RESET_ALL_DATA_CHANNEL),
  /**
   * Take a picture of this window, for the feedback dialog's "Capture app"
   * (feedback-attachments PR 3).
   *
   * The desktop half of a screenshot the browser has to build out of the DOM.
   * `webContents.capturePage()` hands back the pixels that are really on screen,
   * so nothing about fonts, shadows or transforms has to be re-derived and got
   * wrong. It photographs **this page and nothing else** — never the desktop,
   * never another window — which is what the dialog's privacy line promises.
   *
   * **Hide whatever is standing in front of the app first**, and wait for a
   * repaint before calling: the picture is of the window as it stands, so the
   * dialog would otherwise photograph itself. The renderer's seam
   * (`shared/lib/app-capture.ts`) does exactly that around this call.
   *
   * Never rejects: a failure comes back as `{ ok: false, message }`, in words
   * meant for the person who clicked.
   */
  captureAppView: (): Promise<CaptureAppViewResult> => ipcRenderer.invoke(CAPTURE_APP_VIEW_CHANNEL),
  /**
   * The native file dialog, for Settings → Server → Network's "Choose…" on
   * company certificates. Answers with the picked path, or `null` when the
   * person cancelled; saving it is the renderer's job, through the
   * operator-only config route. Never rejects.
   */
  chooseCertificateFile: (): Promise<CertificateFilePickResult> =>
    ipcRenderer.invoke(CHOOSE_CERTIFICATE_FILE_CHANNEL),
  /**
   * Settings → This computer → Terminal command (DOR-3105): read its state, fresh
   * each time, or install or remove `~/.local/bin/dorkos`. Never rejects.
   */
  terminalCommand: {
    status: (): Promise<TerminalCommandResult> =>
      ipcRenderer.invoke(TERMINAL_COMMAND_STATUS_CHANNEL),
    install: (): Promise<TerminalCommandResult> =>
      ipcRenderer.invoke(TERMINAL_COMMAND_INSTALL_CHANNEL),
    remove: (): Promise<TerminalCommandResult> =>
      ipcRenderer.invoke(TERMINAL_COMMAND_REMOVE_CHANNEL),
  },
  /**
   * A scrubbed, bounded tail of the shell's OWN log, for a bug report filed
   * from the desktop app (DOR-2045).
   *
   * The server child writes its own structured log and the report already
   * carries an excerpt of it. This is the other one — the Electron main
   * process's `main.log`, which the server cannot see at all, and which is the
   * only record of what the shell did to this window. The server child's
   * forwarded output is filtered out of it on the main side, so the two
   * excerpts in a report do not duplicate each other.
   *
   * Never rejects and never throws: an unreadable log resolves `undefined`,
   * because no log is a reason to lose a bug report someone is trying to send.
   */
  getShellLogExcerpt: (): Promise<string | undefined> =>
    ipcRenderer.invoke(SHELL_LOG_EXCERPT_CHANNEL),
  /** The current platform (darwin, win32, linux). */
  platform: process.platform,
  /**
   * This window's remembered tabs and Recently closed, kept by the main process
   * across quits, restarts and crashes (`main/tab-session/`).
   */
  tabSession: {
    /**
     * This window's tabs as last saved, or `null` for a new window. Synchronous
     * on purpose: the tab store is built before first paint and must not render
     * a strip it then has to replace.
     */
    getInitial: (): WindowTabs | null => ipcRenderer.sendSync(TAB_SESSION_INITIAL_CHANNEL),
    /** Save this window's whole tab list. Called on every change; the disk write is debounced. */
    save: (tabs: WindowTabs): void => ipcRenderer.send(TAB_SESSION_SAVE_CHANNEL, tabs),
    /** File tabs the person closed under Recently closed, in strip order. */
    recordClosed: (closed: Array<Pick<ClosedTab, 'tab' | 'index'>>): void =>
      ipcRenderer.send(TAB_SESSION_CLOSED_CHANNEL, closed),
    /**
     * Take the entry `key` names (default the newest) out of Recently closed,
     * or `null` when it is no longer there.
     */
    reopen: (key?: { tabId: string; closedAt: number }): Promise<ClosedTab | null> =>
      ipcRenderer.invoke(TAB_SESSION_REOPEN_CHANNEL, key),
    /** Recently closed as it stands, newest first. */
    getRecentlyClosed: (): Promise<ClosedTab[]> => ipcRenderer.invoke(TAB_SESSION_RECENT_CHANNEL),
    /** Subscribe to Recently closed changing, in any window. Returns an unsubscribe. */
    onRecentlyClosedChange: (cb: (list: ClosedTab[]) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, list: ClosedTab[]): void => cb(list);
      ipcRenderer.on(TAB_SESSION_RECENT_CHANGED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(TAB_SESSION_RECENT_CHANGED_CHANNEL, listener);
    },
    /** What DorkOS opens to after a normal quit. */
    getStartupMode: (): Promise<StartupMode | null> =>
      ipcRenderer.invoke(TAB_SESSION_GET_STARTUP_CHANNEL),
    /** Change what DorkOS opens to after a normal quit. Resolves to the saved value. */
    setStartupMode: (mode: StartupMode): Promise<StartupMode | null> =>
      ipcRenderer.invoke(TAB_SESSION_SET_STARTUP_CHANNEL, mode),
  },
  localBrowser: {
    setBounds: (bounds: {
      connectionId: string;
      x: number;
      y: number;
      width: number;
      height: number;
      visible: boolean;
    }): Promise<void> => ipcRenderer.invoke('local-browser:set-bounds', bounds),
    /**
     * Read one guest page's load state, or act on it: Stop, Reload, Go back, or Try again
     * (which reloads only the address the shell itself recorded). `null` when the page
     * isn't this window's to act on.
     */
    page: (
      connectionId: string,
      action: 'read' | 'stop' | 'retry' | 'back' | 'reload'
    ): Promise<LocalBrowserPageState | null> =>
      ipcRenderer.invoke(LOCAL_BROWSER_PAGE_CHANNEL, { connectionId, action }),
    /** Subscribe to guest pages this window shows starting, stopping or failing a load. */
    onPageChange: (cb: (state: LocalBrowserPageState) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: LocalBrowserPageState): void =>
        cb(state);
      ipcRenderer.on(LOCAL_BROWSER_PAGE_CHANGED_CHANNEL, listener);
      return () => ipcRenderer.removeListener(LOCAL_BROWSER_PAGE_CHANGED_CHANNEL, listener);
    },
    /** Subscribe to browser keys pressed in the native guest page (DOR-4432). */
    onShortcut: (
      cb: (input: { connectionId: string; shortcut: LocalBrowserShortcut }) => void
    ): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        input: { connectionId: string; shortcut: LocalBrowserShortcut }
      ): void => cb(input);
      ipcRenderer.on(LOCAL_BROWSER_SHORTCUT_CHANNEL, listener);
      return () => ipcRenderer.removeListener(LOCAL_BROWSER_SHORTCUT_CHANNEL, listener);
    },
    /**
     * A JPEG still of the page this window shows now, or `null` (DOR-4438). It is
     * drawn in the page's place while an app layer covers it, and kept in memory only.
     */
    captureStill: (connectionId: string): Promise<Uint8Array | null> =>
      ipcRenderer.invoke('local-browser:capture-still', connectionId),
  },
  /**
   * Open a URL in the system browser.
   *
   * The one case the renderer cannot handle itself: `window.open` at the app's
   * own `http://localhost:<port>` origin opens a second cockpit window, which
   * is the opposite of leaving. Only `http`/`https` URLs are opened; anything
   * else is ignored, matching the shell's link guards exactly.
   *
   * @param url - The URL to hand to the browser.
   * @returns `true` once the shell has been asked to open it, `false` if the
   * shell's http(s)-only policy declined it. The renderer's link seam turns a
   * `false` into a message the person can see, so this must not collapse a
   * decline into the same resolved promise a success gets (DOR-547).
   */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('open-external', url),
  /**
   * "Confirm it's you" for one held action (DOR-3234): the shell opens its own
   * window for the password and answers with how it ended. The password never
   * passes through this page.
   *
   * @param heldActionId - The id the guarded route answered with.
   */
  confirmStepUp: (heldActionId: string): Promise<StepUpWindowOutcome> =>
    ipcRenderer.invoke(STEP_UP_CONFIRM_CHANNEL, heldActionId),
  /**
   * Subscribe to main-process navigation requests (menu items, the dock
   * menu, and — Chunk D — `dorkos://` deep links), all funneled through the
   * single `navigate` IPC channel (ADR 260709-210223). `cb` receives the
   * client route path to navigate to.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onNavigate: (cb: (path: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string): void => cb(path);
    ipcRenderer.on('navigate', listener);
    return () => ipcRenderer.removeListener('navigate', listener);
  },
  /**
   * Pending-navigation handoff: also marks this renderer as "ready" for the
   * `navigate` hot path (see `navigation.ts`'s `resolvePendingNavigate`).
   * Called once by `useElectronNavigate` on mount, right after subscribing
   * via `onNavigate` — covers a path requested (menu click, `dorkos://` deep
   * link) before this window's renderer existed or had subscribed yet.
   *
   * @returns The queued path, or `null` if nothing is pending.
   */
  getPendingNavigate: (): Promise<string | null> => ipcRenderer.invoke('get-pending-navigate'),
  /**
   * Restart the app to install a downloaded update — wired to the in-app
   * card's "Restart to install" button. Only meaningful once an
   * {@link onUpdateStatus} `downloaded` event has arrived.
   */
  restartToUpdate: (): void => ipcRenderer.send('update:restart'),
  /**
   * Try a failed update download again — wired to the in-app card's retry
   * button. Only meaningful after an {@link onUpdateStatus} `error` that names
   * a version; the outcome arrives as further status events.
   */
  retryUpdate: (): void => ipcRenderer.send('update:retry'),
  /**
   * Subscribe to native updater lifecycle events (checking → available →
   * downloading → downloaded, or not-available / error) so the in-app sidebar
   * card can reflect them. `cb` receives a discriminated-union status.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onUpdateStatus: (cb: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: UpdateStatus): void => cb(status);
    ipcRenderer.on(UPDATE_STATUS_CHANNEL, listener);
    return () => ipcRenderer.removeListener(UPDATE_STATUS_CHANNEL, listener);
  },
  /**
   * Replay the last actionable update status (`downloading`/`downloaded`), or
   * `null`. Called once on mount right after {@link onUpdateStatus}, so a
   * window recreated after `update-downloaded` fired still recovers a waiting
   * update (macOS close→reopen).
   */
  getUpdateStatus: (): Promise<UpdateStatus | null> => ipcRenderer.invoke('get-update-status'),
  /**
   * Subscribe to `Cmd/Ctrl+W` ("Close" in the Window menu — it is relabelled
   * "Close Tab" by whichever change first subscribes here, not before).
   *
   * **Subscribing is what claims the keystroke.** Until you call this, and
   * again after you unsubscribe, `Cmd/Ctrl+W` closes the window immediately
   * with no round trip — the behaviour it had before tabs existed. Subscribe on
   * mount, unsubscribe on unmount, and nothing in between is ambiguous.
   *
   * **The contract, precisely** — once subscribed, the window closes unless you
   * claim the keystroke:
   *
   * - Return `true` from `cb` when you closed a tab. The window stays open.
   * - Return `false` (or nothing) when there was no tab to close. The window
   *   closes immediately — that is the right answer for the last tab.
   * - Throw, and the window closes: a handler that fails must not strand the
   *   keystroke.
   * - Take longer than 3 seconds and the window closes anyway. A person
   *   pressing Cmd+W must never get nothing, so the main process does not wait
   *   on you indefinitely: it races you, and the window wins the tie. **Do your
   *   work synchronously** — a promise is not awaited, and an async handler
   *   loses the race even when it succeeds.
   *
   * Register **one** subscriber. Several may register, but each answers
   * independently and the first answer decides — a `false` from one closes the
   * window even if another would have handled it.
   *
   * `Cmd/Ctrl+Shift+W` ("Close Window") never reaches here; it always closes
   * the window.
   *
   * @param cb - Called on every `Cmd/Ctrl+W`. Return whether you handled it.
   * @returns An unsubscribe function that removes the listener and, once the
   *   last one is gone, hands `Cmd/Ctrl+W` back. Safe to call more than once.
   */
  onCloseTab: (cb: () => boolean | void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, requestId: number): void => {
      let handled = false;
      try {
        handled = cb() === true;
      } catch (err) {
        // A handler that throws must not strand the keystroke — report "not
        // handled" so the window closes, which is what Cmd+W did before tabs.
        console.error('[dorkos] close-tab handler threw; closing the window instead.', err);
      }
      ipcRenderer.send(CLOSE_TAB_ACK_CHANNEL, requestId, handled);
    };
    ipcRenderer.on(CLOSE_TAB_CHANNEL, listener);
    if (++closeTabSubscriptions === 1) ipcRenderer.send(CLOSE_TAB_SUBSCRIBE_CHANNEL);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      ipcRenderer.removeListener(CLOSE_TAB_CHANNEL, listener);
      if (--closeTabSubscriptions === 0) ipcRenderer.send(CLOSE_TAB_UNSUBSCRIBE_CHANNEL);
    };
  },
  /**
   * Restart the server from the "DorkOS stopped" page (DOR-3229). The main
   * process answers only that page, never the app itself, which runs
   * third-party extension code.
   */
  restartAfterStop: (): Promise<void> => ipcRenderer.invoke(RESTART_AFTER_STOP_CHANNEL),
  /**
   * Subscribe to whether the server is being restarted after it stopped
   * (DOR-3229), for the app's "Restarting DorkOS…" bar.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onServerRestarting: (cb: (restarting: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, restarting: boolean): void =>
      cb(restarting);
    ipcRenderer.on(SERVER_RESTARTING_CHANNEL, listener);
    return () => ipcRenderer.removeListener(SERVER_RESTARTING_CHANNEL, listener);
  },
  /**
   * Subscribe to this window's fullscreen state (DOR-563). macOS retracts the
   * traffic lights into the auto-hiding menu bar while fullscreen holds, so
   * the renderer drops the space it otherwise reserves for them (see
   * `AppShell.tsx` and `TitlebarDragStrip.tsx`).
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onFullscreenChange: (cb: (isFullScreen: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFullScreen: boolean): void =>
      cb(isFullScreen);
    ipcRenderer.on(FULLSCREEN_CHANGE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(FULLSCREEN_CHANGE_CHANNEL, listener);
  },
  /**
   * Whether this window is fullscreen right now. Called once by
   * `useElectronFullscreen` right after it subscribes via
   * {@link onFullscreenChange}, so a renderer that mounts (or remounts) after
   * the window already entered fullscreen still recovers the current state
   * instead of waiting for the next transition.
   */
  getFullscreenState: (): Promise<boolean> => ipcRenderer.invoke(GET_FULLSCREEN_STATE_CHANNEL),
  /**
   * Subscribe to this window's OS-level focus state (DOR-254). Deliberately
   * the window's own `focus`/`blur`, not the document's — `useWindowFocusDimming`
   * needs "does the OS still consider this window frontmost", which a DOM
   * `blur` listener in the renderer cannot answer: clicking into an `<iframe>`
   * the cockpit hosts fires the document's own `blur` with no OS focus change
   * at all.
   *
   * @returns An unsubscribe function that removes the listener.
   */
  onFocusChange: (cb: (isFocused: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFocused: boolean): void => cb(isFocused);
    ipcRenderer.on(FOCUS_CHANGE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(FOCUS_CHANGE_CHANNEL, listener);
  },
  /**
   * Whether this window has OS focus right now. Called once by
   * `useWindowFocusDimming` right after it subscribes via
   * {@link onFocusChange}, so a renderer that mounts (or remounts) while the
   * window already lacks focus still recovers the current state instead of
   * waiting for the next transition.
   */
  getFocusState: (): Promise<boolean> => ipcRenderer.invoke(GET_FOCUS_STATE_CHANNEL),
});
