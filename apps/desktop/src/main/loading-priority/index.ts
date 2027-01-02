/**
 * How a window created hidden keeps a normal place in line while it loads.
 *
 * @module main/loading-priority
 */
import type { BrowserWindow } from 'electron';

/**
 * Keep a hidden window's page at normal priority until it has painted.
 *
 * From Electron 45 a new window's page process is a background one until its
 * first page arrives. On macOS that puts its disk reads behind everyone else's,
 * and it has to read Electron's own code from the disk first: during a data
 * update's backup the start-up window stayed away for over a minute (DOR-5786;
 * a like report is electron/electron#55368).
 *
 * Call it right after the first `loadURL` or `loadFile`, which makes the page's
 * process host (before it, this changes nothing), and after the window's own
 * `ready-to-show` listener, so the window is on screen when throttling returns.
 *
 * @param win - A window created hidden, its first load just begun.
 */
export function loadAtNormalPriority(win: BrowserWindow): void {
  win.webContents.setBackgroundThrottling(false);
  win.once('ready-to-show', () => win.webContents.setBackgroundThrottling(true));
}
