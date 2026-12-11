/**
 * Start the server, showing the data update's window when an update makes the
 * wait long, and keeping a failed update on that window until the person
 * chooses.
 *
 * The window appears only when the data is still updating (steps 1 and 2)
 * {@link DATA_UPDATE_WINDOW_DELAY_MS} after the update began, so a quick one
 * shows nothing; once open, it follows steps 3 and 4 to the app. Never
 * for a new install's first start (`firstBoot`), which is not an update. A failed
 * update ends on the window's failed screen, never in the generic
 * "DorkOS couldn't start" box; "Try again" starts the server again in the same
 * window, and its elapsed time keeps counting.
 *
 * @module main/data-update/boot
 */
import log from 'electron-log';

import { isQuitting } from '../quit-guard';
import type { DataUpdateMigration } from '../../shared/data-update-page';
import {
  DataUpdateFailedError,
  isDataStillUpdating,
  onDataUpdate,
  type DataUpdateCause,
} from './progress';
import { hideDataUpdateWindow, nextTryAgain, showDataUpdate } from './window';

/** How long an update runs before its window appears. */
export const DATA_UPDATE_WINDOW_DELAY_MS = 800;

/** What {@link startServerShowingUpdate} needs from the shell. */
export interface DataUpdateBootDeps {
  /** Start the server (`server-process.ts`). */
  startServer: () => Promise<unknown>;
  /** Called each time the window opens: the tray must be there to reach it. */
  onWindowOpened?: () => void;
}

/**
 * Start the server, with the data update's window when one is needed.
 *
 * @param deps - See {@link DataUpdateBootDeps}.
 * @returns `true` once a server is running; `false` when the app is quitting
 *   instead, which the caller takes as "stop starting up".
 * @throws What `startServer` threw, for a failure that is not a data update's.
 */
export async function startServerShowingUpdate(deps: DataUpdateBootDeps): Promise<boolean> {
  let openedAt: number | null = null;
  let step: number | null = null;
  let total: number | null = null;
  let firstBoot = false;
  let delay: NodeJS.Timeout | null = null;

  const show = (
    view:
      | { state: 'running' }
      | {
          state: 'failed';
          cause: DataUpdateCause;
          error: string;
          firstBoot: boolean;
          changed: boolean;
          migration?: DataUpdateMigration;
        }
  ): void => {
    openedAt ??= Date.now();
    if (showDataUpdate({ ...view, openedAt, step, total })) deps.onWindowOpened?.();
  };
  const stopListening = onDataUpdate((event) => {
    if (event.kind === 'started') {
      step = null;
      total = event.total;
      firstBoot = event.firstBoot;
      if (event.firstBoot) return;
      if (openedAt !== null) show({ state: 'running' });
      else if (!delay) {
        delay = setTimeout(() => {
          delay = null;
          // Only while the data itself is still updating: a quick one never flashes a window.
          if (isDataStillUpdating()) show({ state: 'running' });
        }, DATA_UPDATE_WINDOW_DELAY_MS);
      }
    } else if (event.kind === 'step') {
      step = event.step;
      total = event.total;
      if (openedAt !== null) show({ state: 'running' });
    }
  });

  try {
    for (;;) {
      try {
        await deps.startServer();
        return true;
      } catch (err) {
        // A quit stopped the server: nothing to report.
        if (isQuitting()) return false;
        if (!(err instanceof DataUpdateFailedError)) {
          hideDataUpdateWindow();
          throw err;
        }
        log.info('[data-update] Showing the failed update; waiting for the person.');
        const { cause, error, changed, migration } = err.failure;
        ({ step, total } = err.failure);
        // A new install's first start was setting up its data: the screen says so.
        show({
          state: 'failed',
          cause,
          error,
          firstBoot,
          changed,
          ...(migration && { migration }),
        });
        // "Quit" quits from the window; this waits only for "Try again".
        await nextTryAgain();
        step = total = null;
        show({ state: 'running' });
      } finally {
        if (delay) clearTimeout(delay);
        delay = null;
      }
    }
  } finally {
    stopListening();
  }
}
