/**
 * The data update at start-up, on the desktop: the supervisor's timers
 * (`watch.ts`), the "Updating your data" window (`window.ts`), the wait around
 * the server's start (`boot.ts`) and the quit question (`confirm-quit.ts`).
 *
 * @module main/data-update
 */
export { startServerShowingUpdate, DATA_UPDATE_WINDOW_DELAY_MS } from './boot';
export { confirmStoppingDataUpdate } from './confirm-quit';
export { DataUpdateFailedError, isDataUpdateRunning } from './progress';
export { focusDataUpdateWindow, handOffDataUpdateWindow } from './window';
