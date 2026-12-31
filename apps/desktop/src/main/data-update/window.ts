/**
 * The start-up window itself ("Updating your data", "Starting DorkOS").
 *
 * - **Frameless, 480×340, centred, fixed size**, on the app's background
 *   colour; the whole page drags.
 * - **Loads a local file and runs no page script.** Its own preload fills it
 *   in; nothing is exposed to the page. Sandboxed, with context isolation, no
 *   node, no navigation and no new windows, so no other origin ever loads here.
 * - **Closing it is quitting** while the app has no other window: the close is
 *   turned into `app.quit()`, which meets the quit guard's question.
 * - **Gives way to the app's window**, not loads into it: the app's window is
 *   framed, resizable, keeps its own geometry and preload, and none of that can
 *   change on a window that already exists. So the app's window is made as
 *   always, and this one gives way as it appears ({@link handOffDataUpdateWindow}):
 *   never before {@link DATA_UPDATE_MIN_SHOW_MS} on screen, then a
 *   {@link DATA_UPDATE_FADE_MS} fade, or at once when the system asks for
 *   reduced motion.
 *
 * Each IPC answer goes only to this window's own main frame.
 *
 * @module main/data-update/window
 */
import { join } from 'node:path';

import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  systemPreferences,
  type IpcMainInvokeEvent,
} from 'electron';

import {
  DATA_UPDATE_COPY_DETAILS_CHANNEL,
  DATA_UPDATE_GET_VIEW_CHANNEL,
  DATA_UPDATE_PAGE_FILE,
  DATA_UPDATE_PRELOAD_FILE,
  DATA_UPDATE_QUIT_CHANNEL,
  DATA_UPDATE_STEP_NAMES,
  DATA_UPDATE_TRY_AGAIN_CHANNEL,
  DATA_UPDATE_VIEW_CHANNEL,
  failedTitle,
  type DataUpdateView,
} from '../../shared/data-update-page';
import { loadAtNormalPriority } from '../loading-priority';
import { isQuitting } from '../quit-guard';
import { shellBackgroundColor } from '../window-manager';

/**
 * The least time the window stays on screen, so it never flashes up and away.
 *
 * @internal Exported for testing.
 */
export const DATA_UPDATE_MIN_SHOW_MS = 400;

/**
 * How long the window fades out over the app's window as it appears.
 *
 * @internal Exported for testing.
 */
export const DATA_UPDATE_FADE_MS = 150;

/** Opacity steps in the fade: about one a frame. */
const FADE_STEPS = 10;

let win: BrowserWindow | null = null;
let current: DataUpdateView | null = null;
/** When the window first came on screen; `null` until it has. */
let shownAt: number | null = null;
let ipcRegistered = false;
const tryAgainWaiters = new Set<() => void>();

/** The window while it is open, or `null`. */
export function dataUpdateWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

/** Whether an IPC call came from this window's own main frame. */
function fromOwnPage(event: IpcMainInvokeEvent): boolean {
  const own = dataUpdateWindow();
  return (
    own !== null &&
    event.sender === own.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame
  );
}

/**
 * What "Copy details" puts on the clipboard: the failed screen's title, the
 * step, the error, the migration it stopped in when there was one (support's
 * only place to see it), the version.
 *
 * @param view - The failed screen's view.
 */
function dataUpdateDetails(view: Extract<DataUpdateView, { state: 'failed' }>): string {
  const names: readonly string[] = DATA_UPDATE_STEP_NAMES;
  const name = view.step !== null ? names[view.step - 1] : undefined;
  // A start with no update names its step but has no count.
  const where =
    view.step !== null && view.total !== null
      ? `Step ${view.step} of ${view.total}${view.total === names.length ? ` (${name})` : ''}: `
      : name
        ? `${name}: `
        : '';
  const one = view.migration;
  const migration = one ? `Migration ${one.index} of ${one.total} (${one.tag})\n` : '';
  return `${failedTitle(view)}.\n${where}${view.error}\n${migration}DorkOS ${app.getVersion()}`;
}

function registerIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.handle(DATA_UPDATE_GET_VIEW_CHANNEL, (event) => (fromOwnPage(event) ? current : null));
  ipcMain.handle(DATA_UPDATE_TRY_AGAIN_CHANNEL, (event) => {
    if (!fromOwnPage(event) || current?.state !== 'failed') return;
    for (const waiter of [...tryAgainWaiters]) waiter();
    tryAgainWaiters.clear();
  });
  ipcMain.handle(DATA_UPDATE_COPY_DETAILS_CHANNEL, async (event) => {
    if (fromOwnPage(event) && current?.state === 'failed') {
      await clipboard.writeText(dataUpdateDetails(current));
    }
  });
  ipcMain.handle(DATA_UPDATE_QUIT_CHANNEL, (event) => {
    if (fromOwnPage(event)) app.quit();
  });
}

function createWindow(): BrowserWindow {
  registerIpc();
  const created = new BrowserWindow({
    width: 480,
    height: 340,
    center: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    title: 'DorkOS',
    backgroundColor: shellBackgroundColor(),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload', DATA_UPDATE_PRELOAD_FILE),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  const { webContents } = created;
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Closing is quitting, through the one quit guard. Its own quit closes the
  // window for real; the hand-off destroys it, which never asks.
  created.on('close', (event) => {
    if (isQuitting()) return;
    event.preventDefault();
    app.quit();
  });
  created.on('show', () => {
    if (win === created) shownAt ??= Date.now();
  });
  created.once('ready-to-show', () => created.show());
  void created.loadFile(join(__dirname, DATA_UPDATE_PAGE_FILE));
  loadAtNormalPriority(created);
  return created;
}

/**
 * Show `view`, opening the window if it is not open.
 *
 * @param view - What the window shows.
 * @returns Whether this call opened the window.
 */
export function showDataUpdate(view: DataUpdateView): boolean {
  current = view;
  const open = dataUpdateWindow();
  if (open) {
    open.webContents.send(DATA_UPDATE_VIEW_CHANNEL, view);
    return false;
  }
  shownAt = null;
  win = createWindow();
  return true;
}

/** Resolve on the failed screen's next "Try again". */
export function nextTryAgain(): Promise<void> {
  return new Promise((resolve) => tryAgainWaiters.add(resolve));
}

/**
 * Bring the window forward, if it is open.
 *
 * @returns Whether there was a window to bring forward.
 */
export function focusDataUpdateWindow(): boolean {
  const open = dataUpdateWindow();
  if (!open) return false;
  open.show();
  open.focus();
  return true;
}

/** Hide the window, for a start-up failure the generic box reports instead. */
export function hideDataUpdateWindow(): void {
  dataUpdateWindow()?.hide();
}

let holds = 0;
let closeOnRelease: (() => void) | null = null;

/**
 * Keep the window open while a sheet is attached to it ("Quit while
 * updating?"): a hand-off in the meantime waits for the release, so the sheet
 * never loses its parent.
 *
 * @returns The call that lets go; safe to call twice.
 */
export function holdDataUpdateWindow(): () => void {
  holds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    const close = closeOnRelease;
    if (holds === 0 && close) {
      closeOnRelease = null;
      close();
    }
  };
}

/**
 * Give way to the app's window: once it appears, this window stays on top until
 * it has been on screen {@link DATA_UPDATE_MIN_SHOW_MS}, then fades out over
 * {@link DATA_UPDATE_FADE_MS} (at once with reduced motion). If the app's window
 * fails to load or goes, this one closes now. Without an app window (none was
 * made), or with this one never shown, it closes now. An open quit question
 * holds every path ({@link holdDataUpdateWindow}).
 *
 * @param appWindow - The app's primary window.
 */
export function handOffDataUpdateWindow(appWindow: BrowserWindow | null | undefined): void {
  const open = dataUpdateWindow();
  if (!open) return;
  let done = false;
  let timer: NodeJS.Timeout | null = null;
  const stopTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const close = (): void => {
    if (done) return;
    stopTimer();
    if (holds > 0) {
      // A fade cut short by the question: the sheet needs its window seen.
      if (!open.isDestroyed()) open.setOpacity(1);
      closeOnRelease = close;
      return;
    }
    done = true;
    if (!open.isDestroyed()) open.destroy();
    if (win === open) {
      win = null;
      current = null;
      shownAt = null;
    }
  };
  const fade = (step: number): void => {
    if (step >= FADE_STEPS || open.isDestroyed()) return close();
    open.setOpacity(1 - step / FADE_STEPS);
    timer = setTimeout(() => fade(step + 1), DATA_UPDATE_FADE_MS / FADE_STEPS);
  };
  const giveWay = (): void => {
    if (done || timer) return;
    if (holds > 0) {
      closeOnRelease = giveWay;
      return;
    }
    const since = win === open ? shownAt : null;
    if (since === null || open.isDestroyed() || !open.isVisible()) return close();
    // Over the app's window, or neither the wait nor the fade would be seen.
    open.moveTop();
    const wait = since + DATA_UPDATE_MIN_SHOW_MS - Date.now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null;
        giveWay();
      }, wait);
      return;
    }
    if (systemPreferences.getAnimationSettings().prefersReducedMotion) return close();
    fade(0);
  };
  if (!appWindow || appWindow.isDestroyed()) return close();
  appWindow.once('show', giveWay);
  appWindow.once('closed', close);
  // -3 (ERR_ABORTED) is a load replaced by another navigation, not a failure.
  appWindow.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) close();
  });
}
