/// <reference types="vite/client" />

declare global {
  /**
   * The release version this bundle was built from, injected by Vite's `define`
   * (see `vite-define.ts`, which both the web config and the desktop shell's
   * renderer build with). Used as the persisted query cache's buster, so a new
   * build never paints from a previous build's remembered answers.
   *
   * **Declaring a global here is what makes an unsubstituted one compile**, so a
   * bundler that was never given the `define` emits the bare identifier and
   * throws at runtime. That is checked in the emitted bundle by
   * `apps/desktop/scripts/check-renderer-defines.ts`, which reads this file for
   * the names it looks for.
   */
  const __APP_VERSION__: string;

  /**
   * Native updater lifecycle, mirrored from the desktop main process over the
   * `update:status` IPC channel (see the desktop app's `auto-updater.ts`,
   * where this union is the source of truth as `UpdateStatus`). The client
   * package can't import from the desktop main process, so this is kept in
   * sync by hand.
   */
  type DesktopUpdateStatus =
    | { state: 'checking' }
    | { state: 'available'; version: string }
    | { state: 'not-available' }
    /** `version` names what is downloading; absent only from an older shell. */
    | { state: 'downloading'; percent: number; version?: string }
    | { state: 'downloaded'; version: string }
    /** `version` is set only when the error stopped a download of it (DOR-4846). */
    | { state: 'error'; message: string; version?: string }
    /**
     * An update was staged, the app restarted for it, and the version that
     * came back up is still the old one. Decided by the main process at
     * launch, from the intent file it wrote before quitting; `attempts` is how
     * many times this same version has failed to land.
     */
    | { state: 'install-failed'; version: string; attempts: number };

  /**
   * What the desktop updater answers "Check for updates", mirrored from the
   * main process's `InAppUpdateCheck` (`main/updater/in-app-check.ts`, where
   * this union is the source of truth). Kept in sync by hand, like
   * {@link DesktopUpdateStatus}.
   */
  type DesktopUpdateCheck =
    | { outcome: 'up-to-date' | 'downloading' | 'ready' | 'install-failed'; version: string }
    | { outcome: 'not-ready' | 'failed' | 'off' };

  /**
   * How the desktop shell answers "Restart" and "Reset all data",
   * mirrored from the main process's `AdminActionResult` (`main/admin/index.ts`,
   * where this union is the source of truth). Kept in sync by hand, like
   * {@link DesktopUpdateStatus}.
   *
   * A result rather than a rejection because Electron wraps whatever an IPC
   * handler throws — `Error invoking remote method '…': Error: …` — and the
   * whole point of moving these two actions onto the bridge is that neither can
   * put a machine's account of a failure in front of a person again. `message`
   * is written to be read out loud.
   */
  type DesktopAdminResult = { ok: true } | { ok: false; message: string };

  /**
   * What the desktop shell answers the feedback form's "Capture app" with, mirrored from the
   * main process's `CaptureAppViewResult` (`main/capture/index.ts`, where this
   * union is the source of truth). Kept in sync by hand, like
   * {@link DesktopAdminResult}.
   *
   * `dataUrl` is a PNG of this window, un-compressed —
   * `shared/lib/image-compress.ts` is what bounds it before it goes anywhere.
   */
  type DesktopCaptureResult = { ok: true; dataUrl: string } | { ok: false; message: string };

  /** Which frame of this page to print, by its place in `window.frames` (`main/save-pdf`). */
  interface DesktopSavePdfRequest {
    frameIndex: number;
    frameCount: number;
    title: string;
  }

  /** What the desktop shell answers "Save as PDF" with (`SavePdfResult` in `main/save-pdf`). */
  type DesktopSavePdfResult =
    | { status: 'saved'; fileName: string; id: string }
    | { status: 'cancelled' }
    | { status: 'failed' };

  /** What the desktop file dialog answers: the picked path (`null` when cancelled), or why not. */
  type DesktopFilePickResult = { ok: true; path: string | null } | { ok: false; message: string };

  /**
   * The Terminal command row's state (DOR-3105). Mirrors `TerminalCommandStatus` in the desktop
   * shell's `main/terminal-command/state.ts`.
   */
  type DesktopTerminalCommandStatus =
    | { state: 'unavailable' }
    | { state: 'not-installed' }
    | { state: 'installed'; path: string }
    | { state: 'not-found'; path: string; shellFile: string; line: string }
    | {
        state: 'shadowed';
        path: string;
        shellFile: string;
        line: string;
        otherPath: string;
        otherVersion: string | null;
      };

  /** What reading, installing or removing the Terminal command answers. */
  type DesktopTerminalCommandResult =
    { ok: true; status: DesktopTerminalCommandStatus } | { ok: false; message: string };

  /** One remembered tab, as the desktop shell keeps it (`AppTab` in the tab store). */
  interface DesktopSavedTab {
    id: string;
    href: string;
    history: string[];
    cursor: number;
    pinned?: boolean;
    lastViewedAt?: number;
  }

  /** One window's remembered tabs. */
  interface DesktopWindowTabs {
    tabs: DesktopSavedTab[];
    activeTabId: string | null;
  }

  /** A tab in Recently closed: the tab, where it sat, and when it closed. */
  interface DesktopClosedTab {
    tab: DesktopSavedTab;
    index: number;
    closedAt: number;
  }

  /** What DorkOS opens to after a normal quit. */
  type DesktopStartupMode = 'reopen' | 'fresh';
  /**
   * One Agent browser page's loads, as the desktop shell saw them (DOR-4430, DOR-4431).
   * `failure.code` is Chromium's `ERR_…` code, or `CRASHED`; host and url are the browser's
   * own record. Mirrors `GuestPageState` in `apps/desktop/src/main/local-browser/page-events.ts`.
   */
  interface DesktopBrowserPageState {
    connectionId: string;
    loading: boolean;
    failure: { code: string; host: string; url: string } | null;
    /** The site refuses this browser (DOR-4097); the host is from the page's address. */
    refusal?: { kind: 'sign-in' | 'blocked'; host: string } | null;
  }

  /**
   * One browser key the desktop shell forwards from its native page: only the ones a
   * browser takes before the page (mirrors `GuestShortcut` in the shell's `page-keys.ts`).
   */
  type DesktopBrowserShortcut = 'focus-address' | 'reload' | 'copy-address';

  /** API exposed by the Electron preload script via contextBridge. */
  interface ElectronAPI {
    /**
     * This window's remembered tabs and Recently closed, kept by the desktop
     * main process across quits, restarts and crashes. The preload
     * (`apps/desktop/src/preload/index.ts`) is the authoritative version.
     */
    tabSession?: {
      /** This window's tabs as last saved, or `null` for a new window. Synchronous. */
      getInitial(): DesktopWindowTabs | null;
      /** Save this window's whole tab list. */
      save(tabs: DesktopWindowTabs): void;
      /** File tabs the person closed under Recently closed, in strip order. */
      recordClosed(closed: Array<{ tab: DesktopSavedTab; index: number }>): void;
      /** Take the entry `key` names (default the newest) out of Recently closed. */
      reopen(key?: { tabId: string; closedAt: number }): Promise<DesktopClosedTab | null>;
      /** Recently closed, newest first. */
      getRecentlyClosed(): Promise<DesktopClosedTab[]>;
      /** Subscribe to Recently closed changing, in any window. */
      onRecentlyClosedChange(cb: (list: DesktopClosedTab[]) => void): () => void;
      /** What DorkOS opens to after a normal quit. */
      getStartupMode(): Promise<DesktopStartupMode | null>;
      /** Change what DorkOS opens to after a normal quit. */
      setStartupMode(mode: DesktopStartupMode): Promise<DesktopStartupMode | null>;
    };
    /** Position the scoped native browser guest; hiding keeps its live page and sign-ins. */
    localBrowser?: {
      setBounds(input: {
        connectionId: string;
        x: number;
        y: number;
        width: number;
        height: number;
        visible: boolean;
      }): Promise<void>;
      /** Read or act on one guest page's loads; absent on a shell older than DOR-4430. */
      page?(
        connectionId: string,
        action: 'read' | 'stop' | 'retry' | 'back' | 'reload'
      ): Promise<DesktopBrowserPageState | null>;
      /** Subscribe to guest pages this window shows starting, stopping or failing a load. */
      onPageChange?(cb: (state: DesktopBrowserPageState) => void): () => void;
      /** Subscribe to native-page browser keys; absent on a shell older than DOR-4432. */
      onShortcut?(
        cb: (input: { connectionId: string; shortcut: DesktopBrowserShortcut }) => void
      ): () => void;
      /**
       * A JPEG still of the page this window shows now, or `null` (DOR-4438). Absent
       * on a shell older than this call, where a covered page is simply hidden.
       */
      captureStill?(connectionId: string): Promise<Uint8Array | null>;
    };
    /**
     * Get the port the Express server is listening on, or `null` when it is
     * not serving — during startup, after a crash, between restarts. Mirrors
     * the desktop preload's contract; `null` is a normal answer, and
     * `shared/lib/api-base-url.ts` is where the cockpit decides what to do
     * with it.
     */
    getServerPort(): number | null;
    /**
     * The person proof the desktop window's own sign-in got (DOR-3330), or
     * `null`. Absent on a shell older than this call.
     */
    getPersonProof?(): string | null;
    /**
     * The desktop app's per-launch sharing-card key (ADR 261122-133041), or
     * `null`: proves a first-run card render happened in this window. Absent
     * on a shell older than this call.
     */
    getSharingCardKey?(): Promise<string | null>;
    /**
     * Restart the DorkOS server through the desktop shell's own supervisor
     * (DOR-542), instead of `POST /api/admin/restart` — which the server refuses
     * whenever a supervisor owns its lifecycle, because it restarts by
     * re-execing itself and there is nothing here to re-exec into.
     *
     * A success usually ends with this window being reloaded onto the restarted
     * server, so the resolved value is mostly read on the way to a failure.
     */
    restartServer?(): Promise<DesktopAdminResult>;
    /**
     * Delete everything DorkOS has stored and restart the server on an empty
     * data directory — the desktop half of "Reset all data". Same optionality
     * and the same reason as {@link restartServer}.
     */
    resetAllData?(): Promise<DesktopAdminResult>;
    /**
     * Take a picture of this window, for the feedback dialog's "Capture app
     * view" (feedback-attachments PR 3). Photographs **this page and nothing
     * else** — never the desktop, never another window.
     *
     * Hide whatever is in front of the app and wait for a repaint before
     * calling: the picture is of the window as it stands, so the dialog would
     * otherwise photograph itself. `shared/lib/app-capture.ts` is the one place
     * that is done, and is where the browser fallback lives.
     */
    captureAppView?(): Promise<DesktopCaptureResult>;
    /** Print one `<iframe>` of this page to a PDF the person places. Never rejects. */
    savePdf?(request: DesktopSavePdfRequest): Promise<DesktopSavePdfResult>;
    /** Show a PDF {@link savePdf} saved, by its id, in its folder. */
    revealSavedPdf?(id: string): Promise<void>;
    /**
     * Arm the camera for one photo (DOR-4220). Call inside the person's click
     * on the composer's Camera row, then `getUserMedia` at once; the shell
     * refuses every other camera request. `composer/ui/attach/camera-capture.ts`
     * is the one caller.
     */
    armCamera?(): Promise<boolean>;
    /**
     * The native file dialog, for company certificates' "Choose…" in Settings
     * → Server → Network. The picked path, or `null` when cancelled. Mirrors
     * the desktop preload's `chooseCertificateFile`.
     */
    chooseCertificateFile?(): Promise<DesktopFilePickResult>;
    /**
     * Settings → This computer → Terminal command (DOR-3105): `dorkos` in the
     * person's Terminal. Mirrors the desktop preload's `terminalCommand`.
     */
    terminalCommand?: {
      status(): Promise<DesktopTerminalCommandResult>;
      install(): Promise<DesktopTerminalCommandResult>;
      remove(): Promise<DesktopTerminalCommandResult>;
    };
    /**
     * A scrubbed, bounded tail of the desktop shell's OWN log, for a bug report
     * (DOR-2045). Mirrors the desktop preload's `getShellLogExcerpt`.
     *
     * The report's other log excerpt comes from the server and is gathered
     * server-side. This one cannot be: `main.log` belongs to the Electron main
     * process, which the server child cannot see. The server child's forwarded
     * output is filtered out of it, so the two do not duplicate each other.
     */
    getShellLogExcerpt?(): Promise<string | undefined>;
    /** The current platform (darwin, win32, linux). */
    platform: NodeJS.Platform;
    /**
     * Open a URL in the system browser.
     *
     * The reason the seam in `shared/lib/link-navigation.ts` prefers this over
     * `window.open`: at the app's own `http://localhost:<port>` origin the
     * shell turns `window.open` into a second cockpit window, so a promise to
     * leave would not be kept. Only `http`/`https` URLs are opened.
     *
     * @param url - The URL to hand to the browser.
     * @returns `true` if the shell opened it, `false` if its http(s)-only
     * policy declined. A host running an older preload resolves `undefined`,
     * which the seam treats as "no answer" rather than as a decline.
     */
    openExternal(url: string): Promise<boolean>;
    /**
     * "Confirm it's you" for one held action (DOR-3234): the shell takes the
     * password in its own window and answers with how it ended. Absent on a
     * host whose preload predates it.
     *
     * @param heldActionId - The id the guarded route answered with.
     */
    confirmStepUp?(
      heldActionId: string
    ): Promise<
      | { kind: 'confirmed'; status: number; result: unknown }
      | { kind: 'not-confirmed' }
      | { kind: 'ask-again' }
    >;
    /**
     * Subscribe to main-process navigation requests (menu items, dock menu,
     * `dorkos://` deep links — ADR 260709-210223). `cb` receives the client
     * route path to navigate to.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onNavigate(cb: (path: string) => void): () => void;
    /**
     * Pending-navigation handoff: pulls a path that was requested (menu
     * click, `dorkos://` deep link) before this window's renderer existed or
     * had subscribed to `onNavigate` yet. Read-once — the main process clears
     * it after this resolves, so call it exactly once, right after
     * subscribing.
     *
     * @returns The queued path, or `null` if nothing is pending.
     */
    getPendingNavigate(): Promise<string | null>;
    /**
     * Subscribe to `Cmd/Ctrl+W` so the renderer can close one of its in-window
     * tabs instead of the whole window (DOR-540). Mirrors the contract in the
     * desktop preload — read that for the authoritative version.
     *
     * **Subscribing is what claims the keystroke**, and the answer decides what
     * happens: return `true` when you closed a tab and the window stays open;
     * return `false` or nothing and the window closes, which is the right
     * answer for the last tab. Throwing, or taking longer than the main
     * process's backstop timeout, also closes the window — so the handler must
     * do its work **synchronously**.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onCloseTab?(cb: () => boolean | void): () => void;
    /**
     * Restart the app to install a downloaded update — wired to the in-app
     * card's "Restart to install" button. Only meaningful after an
     * {@link onUpdateStatus} `downloaded` event.
     */
    restartToUpdate(): void;
    /**
     * Try a failed update download again — wired to the in-app card's retry
     * button. Only meaningful after an {@link onUpdateStatus} `error` that
     * names a version. Optional: a shell older than DOR-4846 has no retry.
     */
    retryUpdate?(): void;
    /**
     * Ask the native updater for a newer app — wired to "Check for updates".
     * A version it finds also reaches the card through {@link onUpdateStatus}.
     * Optional: an older shell has no such method.
     */
    checkForUpdates?(): Promise<DesktopUpdateCheck | null>;
    /**
     * Subscribe to native updater lifecycle events so the in-app sidebar card
     * can reflect them. `cb` receives a {@link DesktopUpdateStatus}.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onUpdateStatus(cb: (status: DesktopUpdateStatus) => void): () => void;
    /**
     * Replay the last actionable update status (`downloading`/`downloaded`),
     * or `null`. Called once on mount right after {@link onUpdateStatus} so a
     * window recreated after `update-downloaded` fired still recovers a
     * waiting update (macOS close→reopen).
     */
    getUpdateStatus(): Promise<DesktopUpdateStatus | null>;
    /**
     * Report that this window really came up, to the desktop shell's renderer
     * supervisor (DOR-1453). Silence past its deadline is what makes it reload
     * the window, and eventually replace it with a static recovery page.
     *
     * **Called from one place only** — the boot sentinel's `done()` in
     * `index.html` — so the shell and the sentinel cannot end up with two
     * different definitions of "the app is up". Nothing else in the client
     * should call it.
     */
    reportAlive?(): void;
    /**
     * Subscribe to this window's fullscreen state (DOR-563). macOS retracts
     * the traffic lights into the auto-hiding menu bar while fullscreen
     * holds, so the renderer drops the space it otherwise reserves for them.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onFullscreenChange?(cb: (isFullScreen: boolean) => void): () => void;
    /**
     * Whether this window is fullscreen right now. Called once on mount right
     * after {@link onFullscreenChange}, so a renderer that mounts (or
     * remounts) after the window already entered fullscreen still recovers
     * the current state.
     */
    getFullscreenState?(): Promise<boolean>;
    /**
     * Subscribe to whether the desktop app is restarting a server that
     * stopped on its own (DOR-3229), for the "Restarting DorkOS…" bar.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onServerRestarting?(cb: (restarting: boolean) => void): () => void;
    /**
     * Subscribe to this window's OS-level focus state (DOR-254). Deliberately
     * the window's own `focus`/`blur`, not the document's: clicking into an
     * `<iframe>` the app hosts (an MCP app frame, an embedded browser)
     * fires the document's own DOM `blur` with no OS focus change at all, so
     * only the main process can answer this correctly.
     *
     * @returns An unsubscribe function that removes the listener.
     */
    onFocusChange?(cb: (isFocused: boolean) => void): () => void;
    /**
     * Whether this window has OS focus right now. Called once on mount right
     * after {@link onFocusChange}, so a renderer that mounts (or remounts)
     * while the window already lacks focus still recovers the current state.
     */
    getFocusState?(): Promise<boolean>;
  }

  interface Window {
    electronAPI?: ElectronAPI;

    __dorkosBoot?: {
      /**
       * Boot succeeded: cancel the watchdog and stop buffering early errors.
       * Called once, at `main.tsx`'s render call.
       */
      done(): void;
    };
  }
}

export {};
