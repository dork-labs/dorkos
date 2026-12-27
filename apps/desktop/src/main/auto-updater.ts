import { autoUpdater } from 'electron-updater';
import type { ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater';
import { app, autoUpdater as nativeAutoUpdater, dialog } from 'electron';
import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import log from 'electron-log';
import { resolveDataDirectory } from './dork-home';
import { confirmInterruptingAgents } from './quit-guard';
import { startServer, stopServer } from './server-process';
import { pointWindowsAtServer } from './server-crash-recovery';
import { purgeStaleStagedUpdates } from './updater/cache';
import { startBackgroundChecks } from './updater/background-checks';
import { runInAppCheck, type InAppUpdateCheck } from './updater/in-app-check';
import { updaterLog, updaterLogPath } from './updater/log';
import { isReleaseNotReadyError } from './updater/release-not-ready';
import { cancelAppRestart, markAppRestart } from './tab-session';
import {
  clearUpdateIntent,
  isAtLeastVersion,
  isNewerVersion,
  readUpdateIntent,
  writeUpdateIntent,
} from './updater-intent';

/** The IPC channel the main process pushes {@link UpdateStatus} events to the renderer on. */
export const UPDATE_STATUS_CHANNEL = 'update:status';

/**
 * The native updater's lifecycle, mirrored to the renderer so the in-app
 * sidebar card can reflect it (the desktop counterpart to the web/npm upgrade
 * card). Sent on {@link UPDATE_STATUS_CHANNEL} as a discriminated union.
 *
 * This type is re-declared as `DesktopUpdateStatus` in the client's
 * `vite-env.d.ts` — the client package can't import from the desktop main
 * process, so the two must be kept in sync by hand.
 */
export type UpdateStatus =
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'not-available' }
  /**
   * `version` comes from the `update-available` that started the download
   * (electron-updater's `ProgressInfo` carries none), so the card can name the
   * real version. Absent only if progress ever arrived before that event.
   */
  | { state: 'downloading'; percent: number; version?: string }
  | { state: 'downloaded'; version: string }
  /**
   * `version` is set only when the error stopped a download of that version
   * (DOR-4846). A failed background check has none: there was nothing to show
   * and nothing the person can retry.
   */
  | { state: 'error'; message: string; version?: string }
  /**
   * An update was staged, the app restarted for it, and the version that came
   * back up is still the old one — the failure Squirrel cannot report in-process
   * (see `updater-intent.ts`). Decided at launch, never during a session.
   */
  | { state: 'install-failed'; version: string; attempts: number };

/**
 * Download progress is logged once per this many percent. electron-updater
 * reports progress many times a second; one line per tick would bury the lines
 * that say whether the download started, stalled or failed.
 */
const PROGRESS_LOG_STEP_PERCENT = 10;

/** The last progress step logged for the current download, or -1 before the first. */
let lastLoggedProgressStep = -1;

/**
 * Point-in-time accessor for the main window, supplied by `index.ts` at
 * `setupAutoUpdater` time and reused by `checkForUpdatesInteractive`.
 *
 * Stored rather than imported: `index.ts` calls `setupAutoUpdater`, so this
 * module importing `index.ts` back (to fetch the window) would form a cycle.
 * `menu.ts` receives the same accessor as a parameter for the same reason.
 */
let getMainWindow: (() => BrowserWindow | null) | null = null;

/** True while a foreground ("Check for Updates…") check is in flight — gates which events show a dialog vs. only log. */
let checkingInteractively = false;

/**
 * The version being downloaded: set by `update-available`, cleared when the
 * download lands or there is nothing to download. Progress and errors are
 * tagged with it, because neither event says which version it is about.
 */
let downloadingVersion: string | null = null;

/** The version whose download last failed, for {@link retryUpdateDownload}. */
let failedDownloadVersion: string | null = null;

/** True from the start of a check until it answers or breaks. */
let checkInFlight = false;

/** The version downloaded this session. Cleared by any error, or when nothing is newer. */
let stagedVersion: string | null = null;

/**
 * The staged version Squirrel then turned down. Checking again only stages the
 * whole app once more, so it keeps the slow pace of an update that waits.
 */
let rejectedVersion: string | null = null;

/** True while a restart asks about running agents and stops the server. */
let preparingRestart = false;

/**
 * The update status a freshly-mounted renderer should start from, retained so a
 * renderer that mounts *after* the event fired can recover it via the
 * `get-update-status` IPC — the analogue of
 * `navigation.ts`'s pending-navigate replay. This matters on macOS: closing the
 * window (`mainWindow` → null, app stays alive) then reopening mounts a fresh
 * React tree that would otherwise never learn a `downloaded` update is waiting,
 * stranding it with no in-app restart affordance (the native dialog having been
 * suppressed).
 *
 * Whatever the renderer would be showing, in other words — {@link foldForReplay}
 * applies the renderer's own folding rule, so this is not "the last actionable
 * status" but "the status a window opened right now should start from". An
 * `error` that superseded a `downloaded` is stored, because a renderer that
 * replayed the `downloaded` instead would offer a restart the live window had
 * already stopped offering.
 */
let lastStatus: UpdateStatus | null = null;

/**
 * Whether this run has already written an install intent.
 *
 * Both paths that install an update end in a quit, and the in-app restart runs
 * through BOTH of them — {@link prepareUpdateRestart} records the attempt, then
 * `quitAndInstall()`'s own `app.quit()` reaches the quit guard, which asks
 * again. Without this, one restart would count as two attempts and push the
 * card to "Download fresh copy" after a single ordinary failure.
 *
 * Cleared by {@link resetUpdateRestartState}, which the updater's `error`
 * handler calls: a restart that Squirrel rejected while the app stayed up is
 * over, and the next click is a genuinely new attempt.
 */
let intentRecorded = false;

/**
 * Set up automatic updates via GitHub Releases: checks on launch and often
 * after (see `updater/background-checks.ts`, unless switched off), downloads
 * silently, and prompts the user to restart once an update is ready (see `checkForUpdatesInteractive` for the
 * menu-triggered foreground path, which shares these event listeners).
 *
 * No-ops entirely when `!app.isPackaged` — dev builds are unsigned and
 * unpackaged, so electron-updater has no signature to verify and no
 * installer artifact to apply; wiring it up in dev would only produce
 * confusing errors.
 *
 * @param mainWindowAccessor - Point-in-time accessor for the current main
 *   window, used to anchor dialogs. Stored for later use by
 *   `checkForUpdatesInteractive`.
 */
export function setupAutoUpdater(mainWindowAccessor: () => BrowserWindow | null): void {
  getMainWindow = mainWindowAccessor;

  if (!app.isPackaged) return;

  // The updater's lines go to their own file, which main.log's rotation cannot
  // take with it (DOR-4847). One line here says where, for whoever opens main.log.
  autoUpdater.logger = updaterLog;
  log.info(`[updater] Updater lines are written to ${updaterLogPath(resolveDataDirectory())}.`);
  autoUpdater.autoInstallOnAppQuit = true;

  // Judge the previous attempt before asking for a new one. Ordering matters
  // twice over: a verdict of `install-failed` has to be latched before the
  // launch check starts emitting, and the check that follows will re-download
  // the very version that just failed — which {@link foldForReplay} is what
  // stops from reading as good news.
  judgeLastInstallAttempt();

  // Then clear out anything staged that this version has already caught up
  // with, before the first check can stage something new on top of it.
  purgeStaleStagedUpdates();

  autoUpdater.on('checking-for-update', () => {
    updaterLog.info(`[updater] Checking for an update (running ${app.getVersion()}).`);
    checkInFlight = true;
    sendUpdateStatus({ state: 'checking' });
  });

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    updaterLog.info(`[updater] Update available: ${info.version}. Downloading it.`);
    lastLoggedProgressStep = -1;
    sendUpdateStatus({ state: 'available', version: info.version });
    checkInFlight = false;
    // Found again while it waits for a restart: a check that joins a staging
    // already under way gets no second `update-downloaded` to clear this.
    downloadingVersion = info.version === stagedVersion ? null : info.version;
  });

  autoUpdater.on('update-not-available', () => {
    updaterLog.info('[updater] No update available.');
    checkInFlight = false;
    stagedVersion = null;
    rejectedVersion = null;
    downloadingVersion = null;
    failedDownloadVersion = null;
    sendUpdateStatus({ state: 'not-available' });
    if (checkingInteractively) {
      void showMessageBox({
        type: 'info',
        title: 'No Updates Available',
        message: "You're up to date",
        detail: `DorkOS ${app.getVersion()} is the latest version.`,
      });
    }
    checkingInteractively = false;
  });

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    logDownloadProgress(progress);
    sendUpdateStatus({
      state: 'downloading',
      percent: progress.percent,
      ...(downloadingVersion ? { version: downloadingVersion } : {}),
    });
  });

  autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
    updaterLog.info(`[updater] Downloaded ${event.version}; it installs on the next restart.`);
    stagedVersion = event.version;
    rejectedVersion = null;
    downloadingVersion = null;
    failedDownloadVersion = null;
    checkingInteractively = false;
    // Read before the send, which may retire the failure this asks about.
    const knownBad = failedInstallStandingFor(event.version);
    // The renderer's in-app card is the primary "restart to install" surface.
    sendUpdateStatus({ state: 'downloaded', version: event.version });

    // Avoid double-prompting: when a window is present, the in-app card owns
    // the restart affordance, so suppress the native dialog. Only fall back to
    // the native "Update Ready" dialog when there's no window to host the card
    // (macOS keeps the app alive with zero windows open).
    const win = getMainWindow?.();
    if (win && !win.isDestroyed()) return;

    if (knownBad) {
      // This exact version already failed to install, and the background check
      // re-stages it indefinitely — so this dialog would offer, over and over,
      // the one action known not to work.
      //
      // Silence rather than a second dialog offering the download page: there
      // is no window here, so acting on anything means opening one, and doing
      // that shows the card that already carries the honest remedy. A native
      // dialog would only duplicate the platform download map into the main
      // process to say the same thing a beat earlier.
      updaterLog.info(
        `[updater] Not offering a restart for ${event.version}: it is already recorded as failing to install.`
      );
      return;
    }

    void showMessageBox({
      type: 'info',
      title: 'Update Ready',
      message: `DorkOS ${event.version} is ready to install.`,
      detail: 'The update will be applied when you restart the app.',
      buttons: ['Restart Now', 'Later'],
    }).then(({ response }) => {
      // Same path as the in-app card, so the "agents are still working"
      // question and the window-all-closed suppression apply here too.
      if (response === 0) void beginUpdateRestart();
    });
  });

  // Electron's *native* updater announces the install-quit as it begins, which
  // is the most precise "the restart is happening now" signal available — it
  // arrives on the deferred macOS branch too, whenever Squirrel finally
  // finishes. Refreshing here keeps the confirmation valid for a restart that
  // took longer than the grace window.
  //
  // A refinement, never the mechanism: it is verified to fire from
  // electron-updater's `BaseUpdater` (`out/BaseUpdater.js` emits it by hand
  // before `app.quit()`) and from Electron's own MSIX updater, but on macOS it
  // comes from the C++ binding, which could not be verified from here. Nothing
  // above depends on it firing.
  nativeAutoUpdater.on('before-quit-for-update', () => {
    updaterLog.info('[updater] The installer announced its restart (before-quit-for-update).');
    armUpdateRestart();
  });

  autoUpdater.on('error', (err: Error) => {
    // Whatever else this error is, it means no restart is happening. On macOS
    // this is how an armed restart realistically dies: `quitAndInstall()` took
    // its deferred branch and returned, and Squirrel then rejected the update.
    // Neither piece of state may outlive the attempt — and neither may the
    // stopped server, which this restart took down for a quit that is now not
    // coming. Recovering first, because it reads the state before clearing it.
    void recoverFromStalledRestart(`the updater reported: ${err.message}`);
    resetUpdateRestartState();

    // Taken before either branch: whichever runs, this download is over.
    const stoppedDownload = downloadingVersion;
    downloadingVersion = null;
    // No check was running, so this is the installer refusing what was staged.
    rejectedVersion = checkInFlight ? null : stagedVersion;
    stagedVersion = null;
    checkInFlight = false;

    // A not-yet-ready release (metadata file 404) means "nothing to install
    // right now", not a failure. Surface it like `update-not-available` so the
    // sidebar card never turns red and an interactive check gets a calm notice
    // instead of a raw HttpError stack trace.
    if (isReleaseNotReadyError(err)) {
      updaterLog.info(
        '[updater] Update metadata not published yet; treating as no update available.',
        err.message
      );
      failedDownloadVersion = null;
      sendUpdateStatus({ state: 'not-available' });
      if (checkingInteractively) {
        void showMessageBox({
          type: 'info',
          title: 'Update Not Ready Yet',
          message: 'A newer version is being prepared.',
          detail:
            'The latest release is still finishing its upload. Please check again in a few minutes.',
        });
      }
      checkingInteractively = false;
      return;
    }

    // Logged on both paths: a dialog someone dismissed is not a record.
    updaterLog.error('[updater] Update error:', err);
    // Tagged with the version only when a download was under way, so the card
    // offers a retry for a failed download and stays quiet for a failed check.
    failedDownloadVersion = stoppedDownload;
    sendUpdateStatus({
      state: 'error',
      message: err.message,
      ...(stoppedDownload ? { version: stoppedDownload } : {}),
    });
    if (checkingInteractively) {
      void showMessageBox({
        type: 'error',
        title: 'Update Check Failed',
        message: 'DorkOS could not check for updates.',
        detail: err.message,
      });
    }
    checkingInteractively = false;
  });

  // Check on launch, then often, unless a switch turns them off.
  startBackgroundChecks(
    // The `error` listener has already logged a failure and told the card.
    () => void autoUpdater.checkForUpdatesAndNotify().catch(() => undefined),
    () => {
      if (downloadingVersion || preparingRestart || restartArmed) return 'busy';
      return (pendingInstallVersion() ?? rejectedVersion) ? 'staged' : 'idle';
    }
  );
}

/**
 * Log a download's progress once per {@link PROGRESS_LOG_STEP_PERCENT}, so the
 * updater log shows a download starting, moving and finishing without a line
 * per tick.
 *
 * @param progress - The progress electron-updater just reported.
 */
function logDownloadProgress(progress: ProgressInfo): void {
  const step = Math.floor(progress.percent / PROGRESS_LOG_STEP_PERCENT);
  if (step <= lastLoggedProgressStep) return;
  lastLoggedProgressStep = step;
  updaterLog.info(
    `[updater] Downloading: ${Math.floor(progress.percent)}% ` +
      `(${progress.transferred} of ${progress.total} bytes, ${Math.round(progress.bytesPerSecond)} B/s).`
  );
}

/**
 * Trigger a foreground update check from the "Check for Updates…" menu item.
 *
 * Unlike the background checks in `setupAutoUpdater`, every outcome is
 * surfaced to the user via a native dialog anchored to the main window:
 * no update found ("You're up to date"), a download-then-restart-prompt
 * flow (shared with the background path), a calm "not ready yet" notice when
 * the newest release exists but its installer has not finished uploading (see
 * {@link isReleaseNotReadyError}), or an error dialog for a genuine failure. A
 * background check never shows an "up to date" dialog — only this path does.
 *
 * No-ops when `!app.isPackaged`, matching `setupAutoUpdater`. The menu item
 * is already disabled in that case; this guard is defensive in case the two
 * ever fall out of sync.
 */
export function checkForUpdatesInteractive(): void {
  if (!app.isPackaged) return;

  checkingInteractively = true;
  autoUpdater.checkForUpdates().catch((err: unknown) => {
    // electron-updater both emits `error` and rejects the returned promise on
    // failure. The `error` handler runs first and clears the flag, so if it is
    // already false the outcome was surfaced there — skip to avoid a double
    // dialog. This branch only handles a rejection with no matching `error`
    // event.
    if (!checkingInteractively) return;
    checkingInteractively = false;
    const error = err instanceof Error ? err : new Error(String(err));
    // Reaching here means no `error` event fired, so no status was sent yet —
    // resolve the renderer card off `checking` to match the outcome (the
    // `error` event path already sends its own status before this runs).
    if (isReleaseNotReadyError(error)) {
      sendUpdateStatus({ state: 'not-available' });
      void showMessageBox({
        type: 'info',
        title: 'Update Not Ready Yet',
        message: 'A newer version is being prepared.',
        detail:
          'The latest release is still finishing its upload. Please check again in a few minutes.',
      });
      return;
    }
    updaterLog.error('[updater] Update check failed:', error);
    sendUpdateStatus({ state: 'error', message: error.message });
    void showMessageBox({
      type: 'error',
      title: 'Update Check Failed',
      message: 'DorkOS could not check for updates.',
      detail: error.message,
    });
  });
}

/**
 * Check for an update from the app's own page, via the `update:check` IPC, and
 * answer what was found. Opens no native dialog; see `updater/in-app-check.ts`.
 *
 * Like {@link retryUpdateDownload}, a check after a failed download keeps that
 * version named, so a second failure keeps the card's retry button.
 */
export function checkForUpdatesInApp(): Promise<InAppUpdateCheck> {
  const facts = {
    readyVersion: lastStatus?.state === 'downloaded' ? lastStatus.version : null,
    downloadingVersion,
    hasFailedToInstall: failedInstallStandingFor,
  };
  downloadingVersion ??= failedDownloadVersion;
  return runInAppCheck(facts);
}

/**
 * Try a failed download again, from the sidebar card's retry button
 * (DOR-4846), via the `update:retry` IPC.
 *
 * A fresh check rather than a bare download: electron-updater downloads on its
 * own once a check finds the update, and a check is the only way back in after
 * an error. Silent like the background checks; the outcome reaches the card as
 * status events. Until the check says otherwise, an error is still about the
 * version that failed, so a retry that fails offline keeps its retry button.
 *
 * No-ops when `!app.isPackaged`, matching {@link setupAutoUpdater}.
 */
export function retryUpdateDownload(): void {
  if (!app.isPackaged) return;
  downloadingVersion = failedDownloadVersion;
  // The `error` listener already reports a failure as status; the rejection
  // that comes with it carries nothing more.
  autoUpdater.checkForUpdates().catch(() => undefined);
}

/**
 * How long a confirmed restart may skip the quit confirmation.
 *
 * The skip exists because the person authorised this exact interruption
 * moments ago; it is that authorisation, not a flag, that has to expire. Ten
 * minutes is far longer than Squirrel needs to pull an already-downloaded
 * update over the loopback proxy and check its signature, and short enough
 * that a restart which silently never happens cannot disable the confirmation
 * for a working day. Expiring early costs one extra dialog during an update.
 * Expiring late costs agents killed without being asked, so it errs short.
 */
const RESTART_CONFIRMED_GRACE_MS = 10 * 60_000;

/**
 * How long a handed-off restart has to actually take the process, before the
 * app assumes it is not going to and brings itself back to life.
 *
 * There is a branch where `quitAndInstall()` returns having issued **nothing**:
 * `MacUpdater` quits only `if (this.squirrelDownloadedUpdate)`, and otherwise
 * registers a deferred listener and returns — and with `autoInstallOnAppQuit`
 * true it does not even ask Squirrel to check, because the download already
 * did. If Squirrel then fails silently, which is the whole reported condition
 * (electron/electron#8912), nothing further arrives: no quit, no `error`, no
 * event of any kind. The server is already stopped by then, so without a
 * deadline the app sits there for ever as a window in front of nothing.
 *
 * Fifteen seconds is far longer than Squirrel needs to finish an update it has
 * already downloaded and verified, and short enough that nobody sits looking at
 * a dead window wondering. Firing early costs a server restart and an honest
 * "it did not install" card; firing late is the bug.
 */
const STALLED_RESTART_TIMEOUT_MS = 15_000;

/**
 * Whether an update restart is under way, for the sole purpose of keeping the
 * "DorkOS is still running" notice quiet while it happens.
 *
 * `quitAndInstall()` closes every window and only *then* calls `app.quit()`, so
 * `window-all-closed` fires exactly as if a person had closed the last window
 * by hand — and without this it did, complete with a Quit button, in the middle
 * of an update, burning the one-time notice for good. `isQuitting()` cannot
 * cover that: on this path `before-quit` comes afterwards.
 *
 * **This one deliberately survives a `quitAndInstall()` that has not quit yet.**
 * On macOS those are indistinguishable from the outside: `MacUpdater`
 * (`out/MacUpdater.js`) quits only `if (this.squirrelDownloadedUpdate)` and
 * otherwise registers a deferred `update-downloaded` listener and **returns**,
 * with the restart still very much on its way. Clearing this on that branch
 * puts the notice back in the middle of the update — the exact bug it exists to
 * prevent — via the fast-click path, which is the likely one.
 *
 * Being set too long is cheap: the notice is skipped for that close and shown
 * at the next one, because `announceBackgroundRunning` writes its ledger only
 * on the path that actually shows the dialog. It is never allowed to stop a
 * quit (see `index.ts`), so it cannot strand anyone. It is cleared on any
 * updater `error`, which is how a rejected Squirrel update ends.
 */
let restartArmed = false;

/**
 * When the person confirmed the restart, or `null` if they have not.
 *
 * Separate from {@link restartArmed} because the two have opposite tolerances,
 * and one flag serving both is what broke here. Left set too long, this one
 * silently kills mid-run agents on an unrelated quit — so unlike the notice
 * state it is spent on use ({@link consumeUpdateRestart}) and expires
 * ({@link RESTART_CONFIRMED_GRACE_MS}).
 */
let restartConfirmedAt: number | null = null;

/**
 * Is an update restart under way? A peek, for `window-all-closed`, which fires
 * *during* the restart and must not spend the confirmation the quit still needs.
 */
export function isRestartingToUpdate(): boolean {
  return restartArmed;
}

/**
 * Take the person's restart confirmation, if it is still good: `true` means
 * this quit is the restart they already answered for, and the quit guard should
 * not ask again. Spent on read.
 */
export function consumeUpdateRestart(): boolean {
  const confirmedAt = restartConfirmedAt;
  restartConfirmedAt = null;
  return confirmedAt !== null && Date.now() - confirmedAt <= RESTART_CONFIRMED_GRACE_MS;
}

/** Record that a restart is under way and freshly authorised. */
function armUpdateRestart(): void {
  restartArmed = true;
  restartConfirmedAt = Date.now();
}

/**
 * Clear the module's per-run update-restart state.
 *
 * @internal Exported for testing only.
 */
export function resetUpdateRestartState(): void {
  restartArmed = false;
  restartConfirmedAt = null;
  intentRecorded = false;
  clearStalledRestartWatchdog();
}

/**
 * Write down that the update now waiting is about to be installed, so the next
 * launch can tell whether it was.
 *
 * Called from **both** paths that install one: the in-app/native restart
 * ({@link prepareUpdateRestart}) and the ordinary quit that installs on the way
 * out (`autoInstallOnAppQuit`, reached through the quit sequence in
 * `quit-guard.ts`). One helper for both, and idempotent per run, because the
 * restart path reaches the quit guard as well — see {@link intentRecorded}.
 *
 * Records nothing unless an update is genuinely staged — see
 * {@link pendingInstallVersion} — so an ordinary quit with no update waiting
 * writes no file and the next launch has nothing to judge.
 */
export function recordUpdateInstallIntent(): void {
  if (!app.isPackaged || intentRecorded) return;
  const version = pendingInstallVersion();
  if (!version) return;
  intentRecorded = true;
  const intent = writeUpdateIntent(version);
  if (intent) {
    updaterLog.info(
      `[updater] Recorded install attempt ${intent.attempts} for ${intent.offeredVersion}.`
    );
  }
}

/**
 * The version this quit is about to hand to the installer, or `null` when a
 * quit installs nothing.
 *
 * Two states mean an update is staged on disk, and **both have to count**:
 *
 * - `downloaded` — the ordinary case, staged during this session.
 * - `install-failed` — staged during an earlier session and still sitting
 *   there. `autoInstallOnAppQuit` hands it to Squirrel again on every quit, so
 *   each of those quits is a further attempt. Counting only `downloaded`
 *   froze `attempts` at 1 for ever: the count that decides "stop re-offering
 *   the restart" could never reach 2, and the warn line reported one attempt
 *   for a machine on its tenth.
 */
function pendingInstallVersion(): string | null {
  if (lastStatus?.state === 'downloaded') return lastStatus.version;
  if (lastStatus?.state === 'install-failed') return lastStatus.version;
  return null;
}

/**
 * Get the app ready to be quit by someone else: ask about anything mid-run,
 * write down what is about to be installed, stop the server, and mark the quit
 * that follows as one the guard must not touch.
 *
 * **The server is stopped here, before the installer is ever called.** That is
 * the whole point. Squirrel arms its install against the termination it starts
 * itself, and the quit guard used to `preventDefault()` that termination,
 * shut the server down, and issue a fresh `app.quit()` in its place — which is
 * not the same quit. A person spent ten days clicking "Restart to install" and
 * getting the old version back every time, with no error anywhere
 * (`plans/archive/desktop-resilience-program.md` §2B). Stopping the server first leaves
 * the guard nothing to do, so it can let the installer's quit run untouched.
 *
 * The cost is a window in front of a stopped server for as long as the handoff
 * takes — and on the branch where `quitAndInstall()` defers and returns having
 * issued nothing, "as long as it takes" can be for ever. That is what
 * {@link STALLED_RESTART_TIMEOUT_MS} bounds: the caller arms a watchdog, and a
 * restart that has not happened by the deadline is recovered from rather than
 * waited on (see {@link recoverFromStalledRestart}).
 *
 * Shared with the manual-overwrite restart (`manual-overwrite.ts`), which needs
 * exactly the same preparation before `app.relaunch()`.
 *
 * @returns Whether the person agreed; `false` means nothing was armed, nothing
 *   was stopped, and the caller must not proceed.
 */
export async function prepareUpdateRestart(): Promise<boolean> {
  preparingRestart = true;
  try {
    return await confirmAndStopForRestart();
  } finally {
    preparingRestart = false;
  }
}

/** The steps of {@link prepareUpdateRestart}, in the order they must happen. */
async function confirmAndStopForRestart(): Promise<boolean> {
  // The question is asked **here**, not from `before-quit`, because by then the
  // answer cannot change anything: on Windows `quitAndInstall()` has already
  // run the installer before it quits, and on macOS it may have handed off to
  // Squirrel and taken the windows with it. Asked from here, "Keep Working"
  // genuinely costs nothing — the installer was never armed, and the update
  // still lands on the next ordinary quit.
  if (!(await confirmInterruptingAgents('restart'))) {
    updaterLog.info('[updater] Restart declined; the update still lands on the next quit.');
    return false;
  }

  // Before the shutdown, not after: a server that hangs on the way down must
  // not cost us the record of what this restart was about to install.
  recordUpdateInstallIntent();

  try {
    await stopServer({ restart: true });
    updaterLog.info('[updater] Server stopped; the quit that follows belongs to the installer.');
  } catch (err) {
    // A server that will not go down must not trap someone in an app they
    // asked to restart. The quit takes the child with it either way.
    updaterLog.error('[updater] The server did not stop cleanly before the restart.', err);
  }

  // Armed last, and after the await rather than before it: this is the token
  // that tells the quit guard to stand aside, and it must not be standing if
  // the shutdown above never resolves.
  armUpdateRestart();
  // From here every window closing is the restart, not the person closing
  // tabs, and the next launch reopens them all (tab-session/).
  markAppRestart();
  return true;
}

/**
 * Hand the staged update to the installer, once anything mid-run has been
 * accounted for and the server is down. See {@link prepareUpdateRestart}.
 */
async function beginUpdateRestart(): Promise<void> {
  updaterLog.info('[updater] Restart to install requested.');
  if (!(await prepareUpdateRestart())) return;
  updaterLog.info('[updater] Calling quitAndInstall().');
  autoUpdater.quitAndInstall();

  // Reached on every platform, and meaningless on the branch that quits
  // straight away: the process is gone long before the timer could fire.
  // `unref()` so a pending watchdog is never itself a reason the app stays up.
  stalledRestartWatchdog = setTimeout(() => {
    void recoverFromStalledRestart('the installer never quit the app');
  }, STALLED_RESTART_TIMEOUT_MS);
  stalledRestartWatchdog.unref();
}

/**
 * The watchdog armed by the last handoff, so a restart that dies loudly (an
 * updater `error`) is not also waited on by a timer.
 */
let stalledRestartWatchdog: NodeJS.Timeout | null = null;

/**
 * Bring the app back from a restart that armed the installer and then did not
 * happen.
 *
 * The server was stopped for a quit that never came, so this is not a tidy-up:
 * until it runs, the app is a window in front of nothing, which is strictly
 * worse than the silent no-op it replaced. It restarts the server, points the
 * windows at wherever it came back, and tells the renderer the install failed —
 * which is the truth, and which the card turns into the one remedy that works.
 *
 * Guarded on {@link restartArmed} and clears it before its first `await`, so
 * the two callers — the watchdog and the updater's `error` handler, which race
 * on exactly this case — recover once between them.
 *
 * @param reason - What made us give up on the restart, for the log.
 */
async function recoverFromStalledRestart(reason: string): Promise<void> {
  if (!restartArmed) return;
  const offered = pendingInstallVersion();
  resetUpdateRestartState();
  // The app is staying, so closing a window is closing tabs again.
  cancelAppRestart();
  updaterLog.warn(`[updater] The restart did not happen (${reason}); bringing the server back up.`);

  try {
    pointWindowsAtServer(await startServer());
  } catch (err) {
    // Nothing left to try from here: the app is already in the state this
    // exists to prevent, and saying so in the log is what is left.
    updaterLog.error('[updater] Could not restart the server after a stalled update restart.', err);
    return;
  }

  if (offered === null) return;
  sendUpdateStatus({
    state: 'install-failed',
    version: offered,
    attempts: readUpdateIntent()?.attempts ?? 1,
  });
}

/** Disarm the stalled-restart watchdog, if one is pending. */
function clearStalledRestartWatchdog(): void {
  if (stalledRestartWatchdog === null) return;
  clearTimeout(stalledRestartWatchdog);
  stalledRestartWatchdog = null;
}

/**
 * Restart the app to apply a downloaded update, driven by the renderer's
 * in-app card (the "Restart to install" button) via the `update:restart` IPC.
 *
 * Shares {@link beginUpdateRestart} with the native restart dialog, so both
 * paths ask the same question and stop the server the same way before the
 * installer is called. No-ops when `!app.isPackaged`, matching
 * {@link setupAutoUpdater} — an unpackaged build has no installer to run.
 */
export async function restartToUpdate(): Promise<void> {
  if (!app.isPackaged) return;
  await beginUpdateRestart();
}

/**
 * The status a renderer mounting now should start from ({@link lastStatus}),
 * for the `get-update-status` replay IPC. `null` until the first check says
 * anything.
 */
export function getLastUpdateStatus(): UpdateStatus | null {
  return lastStatus;
}

/**
 * Decide whether the last install attempt landed, and say so.
 *
 * Runs once per launch, before the first check. A recorded intent whose version
 * the running app has reached is a success — the file goes, and nothing is
 * shown, because a working update is not news. A version the running app has
 * NOT reached is the failure Squirrel could not report: the record is kept (it
 * is what counts the attempts), and the renderer is told, so the card can offer
 * the one remedy that bypasses Squirrel entirely.
 */
function judgeLastInstallAttempt(): void {
  const intent = readUpdateIntent();
  if (!intent) return;

  const running = app.getVersion();
  if (isAtLeastVersion(running, intent.offeredVersion)) {
    clearUpdateIntent();
    return;
  }

  updaterLog.warn(
    `[updater] Update ${intent.offeredVersion} did not install: still running ${running} ` +
      `after ${intent.attempts} attempt(s).`
  );
  sendUpdateStatus({
    state: 'install-failed',
    version: intent.offeredVersion,
    attempts: intent.attempts,
  });
}

/**
 * Fold a status into the one kept for replay.
 *
 * **This is `foldStatus` from the renderer (`use-desktop-updater.ts`), rule for
 * rule**, and it has to stay that way: what a window recreated by
 * `get-update-status` shows must be what the window that stayed open shows. It
 * used to be a looser "latch the actionable ones", and the gap was a real lie —
 * `downloaded` then `error` stored the `downloaded`, so closing and reopening
 * the window brought "Restart to install" back from the dead.
 *
 * So an `error` replaces a stored `downloaded`, a transient
 * (`checking`/`available`/`not-available`) cannot clear a stored download, and
 * a recorded install failure is cleared **only** by a strictly newer version
 * finishing its download — the updater re-stages the exact version that just
 * failed within minutes of every launch.
 *
 * The one knowing divergence: version ordering here is
 * {@link isNewerVersion} (full semver), while the renderer uses the client's
 * shared `isNewer` (numeric core only). They agree on every version our release
 * train produces and can only differ on a prerelease, which the updater channel
 * never offers.
 *
 * @param prev - What is currently stored.
 * @param next - The status just sent.
 */
function foldForReplay(prev: UpdateStatus | null, next: UpdateStatus): UpdateStatus | null {
  if (prev?.state === 'install-failed') {
    const replaced = next.state === 'downloaded' && isNewerVersion(next.version, prev.version);
    return replaced ? next : prev;
  }
  if (REPLACING_STATES.has(next.state)) return next;
  if (prev && (prev.state === 'downloading' || prev.state === 'downloaded')) return prev;
  return next;
}

/** States that replace whatever is showing, rather than deferring to it. */
const REPLACING_STATES: ReadonlySet<UpdateStatus['state']> = new Set([
  'downloading',
  'downloaded',
  'install-failed',
  'error',
]);

/**
 * Is a recorded install failure still standing against `version`?
 *
 * True when the app already knows this exact update (or an older one) will not
 * install. The staged copy on disk is unchanged, so every path that would offer
 * to install it — the native restart dialog most of all — is offering something
 * that cannot work.
 *
 * @param version - The version just staged.
 */
function failedInstallStandingFor(version: string): boolean {
  return lastStatus?.state === 'install-failed' && !isNewerVersion(version, lastStatus.version);
}

/** Push an {@link UpdateStatus} to the tracked main window's renderer, mirroring how `navigation.ts` sends `navigate`. */
function sendUpdateStatus(status: UpdateStatus): void {
  lastStatus = foldForReplay(lastStatus, status);
  const win = getMainWindow?.();
  if (win && !win.isDestroyed()) win.webContents.send(UPDATE_STATUS_CHANNEL, status);
}

/** Show a message box anchored to the current main window, falling back to an unanchored dialog if none is tracked. */
function showMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  const win = getMainWindow?.();
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}
