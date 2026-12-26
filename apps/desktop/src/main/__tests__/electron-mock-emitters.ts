import { EventEmitter } from 'node:events';

/**
 * The parts of the Electron stand-in that are nothing but events. Kept beside
 * `electron-mock.ts`, which exports them and clears them between tests.
 */

/** The mock `powerMonitor`: a test wakes the computer with `.emit('resume')`. */
export const powerMonitor = new EventEmitter();

/**
 * Electron's **own** `autoUpdater` — the one behind `process._linkedBinding`,
 * not electron-updater's wrapper (that lives in `electron-updater-mock.ts`).
 * `before-quit-for-update` is announced here on both platforms, so
 * `auto-updater.ts` listens on it; a test drives it with `.emit(...)`.
 */
export const autoUpdater = new EventEmitter();

/** Drop every listener, so none outlives the test that added it. */
export function resetEmitters(): void {
  powerMonitor.removeAllListeners();
  autoUpdater.removeAllListeners();
}
