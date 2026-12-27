import { BaseWindow, dialog, nativeImage } from 'electron';
import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from 'electron';

/**
 * Message boxes that never pause the app.
 *
 * On macOS, `dialog.showMessageBox` with no parent window runs the box
 * synchronously. Opened from a timer, a finished child process or a closing
 * window, that stops every timer, child process and socket in the main process
 * until someone clicks, which can be hours. A box with a parent does not. So
 * when there is no window to attach to, this makes one nobody can see.
 *
 * @module main/message-box
 */

/** Whether closing a hidden parent is harmless; see {@link allowHiddenParents}. */
let hiddenParentsAllowed = false;

/**
 * Say whether the tray exists, which is what makes a hidden parent safe. It can
 * be the app's last window, and `window-all-closed` quits an app with no tray:
 * "Keep Working" would close the parent and ask about quitting all over again.
 *
 * @param allowed - Whether the app now has a tray.
 */
export function allowHiddenParents(allowed: boolean): void {
  hiddenParentsAllowed = allowed;
}

/** A one-pixel, see-through window for a box to hang from, in front like a box without a parent. */
function openInvisibleParent(): BaseWindow {
  const parent = new BaseWindow({
    width: 1,
    height: 1,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
  });
  parent.center();
  parent.setAlwaysOnTop(true, 'modal-panel');
  return parent;
}

/**
 * Show a message box, attached to `win` when there is one.
 *
 * On macOS with no `win` and no tray, the box still pauses the main process: see
 * {@link allowHiddenParents}. The invisible parent is a `BaseWindow`, so
 * `BrowserWindow.getAllWindows()` never counts it.
 *
 * @param win - The window to attach to, or nothing for a box of its own.
 * @param options - Electron's own options. Set `cancelId`: quitting with the box
 *   open answers it with that, and Electron's default is the first button.
 */
export async function showMessageBox(
  win: BrowserWindow | null | undefined,
  options: MessageBoxOptions
): Promise<MessageBoxReturnValue> {
  if (win && !win.isDestroyed()) return dialog.showMessageBox(win, options);
  if (process.platform !== 'darwin' || !hiddenParentsAllowed) return dialog.showMessageBox(options);
  const parent = openInvisibleParent();
  try {
    // macOS leaves the app's icon off a box that has a parent.
    const icon = nativeImage.createFromNamedImage('NSApplicationIcon');
    return await dialog.showMessageBox(parent, { icon, ...options });
  } finally {
    // Quitting with the box open has already closed it.
    if (!parent.isDestroyed()) parent.destroy();
  }
}
