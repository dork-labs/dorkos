/**
 * The question a quit asks while a data update runs. The quit guard
 * (`quit-guard.ts`) asks it, so Cmd+Q, the tray's Quit and closing the update's
 * window all meet it through the one `before-quit` listener.
 *
 * @module main/data-update/confirm-quit
 */
import { showMessageBox } from '../message-box';
import { isDataStillUpdating } from './progress';
import { dataUpdateWindow, holdDataUpdateWindow } from './window';

/** "Keep updating": the default button and the Escape answer. */
const KEEP_UPDATING = 0;

/**
 * Ask before a quit stops a data update. Resolves `true` at once when no update
 * is running, or once the data is updated (steps 3 and 4): a quit then loses
 * nothing and starts nothing over, so there is nothing to ask. A sheet on the
 * update's window when it is open.
 *
 * @returns Whether to go ahead with the quit.
 */
export async function confirmStoppingDataUpdate(): Promise<boolean> {
  if (!isDataStillUpdating()) return true;
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'Quit while updating?',
    message: 'Quit while updating?',
    detail: 'Nothing is lost, but the update starts over next time.',
    buttons: ['Keep updating', 'Quit anyway'],
    defaultId: KEEP_UPDATING,
    cancelId: KEEP_UPDATING,
    noLink: true,
  };
  const win = dataUpdateWindow();
  if (!win) return (await showMessageBox(null, options)).response !== KEEP_UPDATING;
  // An update that finishes while the sheet is open must not close its parent.
  const release = holdDataUpdateWindow();
  try {
    return (await showMessageBox(win, options)).response !== KEEP_UPDATING;
  } finally {
    release();
  }
}
