/**
 * Start the server, showing the start-up window when the start is slow, and
 * keeping a failed start on that window until the person chooses.
 *
 * The window appears only when the server is not ready
 * {@link DATA_UPDATE_WINDOW_DELAY_MS} after the start began, whatever it is
 * doing, so a quick start shows nothing. It says "Updating your data" while a
 * data update runs and "Starting DorkOS" otherwise (a new install's first start
 * included), and follows the start to the app. A failed update ends on the
 * window's failed screen, never in the generic "DorkOS couldn't start" box; so
 * does any start that fails once the window is open. "Try again" starts the
 * server again in the same window, and its elapsed time keeps counting. A start
 * with no update that fails before the window opens gets the generic box, as
 * it always has.
 *
 * @module main/data-update/boot
 */
import log from 'electron-log';

import { isQuitting } from '../quit-guard';
import type { DataUpdateMigration, StartKind } from '../../shared/data-update-page';
import {
  DataUpdateFailedError,
  onDataUpdate,
  type DataUpdateCause,
  type DataUpdateFailure,
} from './progress';
import { hideDataUpdateWindow, nextTryAgain, showDataUpdate } from './window';

/** How long a start runs before its window appears. */
export const DATA_UPDATE_WINDOW_DELAY_MS = 800;

/** What {@link startServerShowingUpdate} needs from the shell. */
export interface DataUpdateBootDeps {
  /** Start the server (`server-process.ts`). */
  startServer: () => Promise<unknown>;
  /** Called each time the window opens: the tray must be there to reach it. */
  onWindowOpened?: () => void;
}

/**
 * Start the server, with the start-up window when one is needed.
 *
 * @param deps - See {@link DataUpdateBootDeps}.
 * @returns `true` once a server is running; `false` when the app is quitting
 *   instead, which the caller takes as "stop starting up".
 * @throws What `startServer` threw, for a failure the window does not show.
 */
export async function startServerShowingUpdate(deps: DataUpdateBootDeps): Promise<boolean> {
  let openedAt: number | null = null;
  let kind: StartKind = 'start';
  let step: number | null = null;
  let total: number | null = null;
  let startFailure: DataUpdateFailure | null;
  let delay: NodeJS.Timeout | null = null;

  const show = (
    view:
      | { state: 'running' }
      | {
          state: 'failed';
          cause: DataUpdateCause;
          error: string;
          changed: boolean;
          migration?: DataUpdateMigration;
        }
  ): void => {
    openedAt ??= Date.now();
    if (showDataUpdate({ ...view, kind, openedAt, step, total })) deps.onWindowOpened?.();
  };
  const showIfOpen = (): void => {
    if (openedAt !== null) show({ state: 'running' });
  };
  const stopListening = onDataUpdate((event) => {
    if (event.kind === 'started') {
      kind = event.firstBoot ? 'setup' : 'update';
      step = null;
      total = event.total;
      showIfOpen();
    } else if (event.kind === 'step') {
      step = event.step;
      total = event.total;
      showIfOpen();
    } else if (event.kind === 'boot-step') {
      // Sent only when no update ran: a step name, never a count.
      kind = 'start';
      step = event.step;
      total = null;
      showIfOpen();
    } else if (event.kind === 'start-failed') {
      startFailure = event.failure;
    }
  });

  try {
    for (;;) {
      startFailure = null;
      if (openedAt !== null) show({ state: 'running' });
      // Cleared the moment the start settles, so firing means the server is not
      // ready yet. Cleared before a failure is shown, or a fast failure would be
      // painted over by the running screen, with no way to Try again.
      else
        delay = setTimeout(() => {
          if (!isQuitting()) show({ state: 'running' });
        }, DATA_UPDATE_WINDOW_DELAY_MS);
      const settled = (): void => {
        if (delay) clearTimeout(delay);
        delay = null;
      };
      try {
        await deps.startServer();
        settled();
        return true;
      } catch (err) {
        settled();
        // A quit stopped the server: nothing to report.
        if (isQuitting()) return false;
        const failure: DataUpdateFailure | null =
          err instanceof DataUpdateFailedError
            ? err.failure
            : openedAt !== null
              ? startFailure
              : null;
        if (!failure) {
          hideDataUpdateWindow();
          throw err;
        }
        log.info('[data-update] Showing the failed start; waiting for the person.');
        const { cause, error, changed, migration } = failure;
        ({ kind, step, total } = failure);
        show({ state: 'failed', cause, error, changed, ...(migration && { migration }) });
        // "Quit" quits from the window; this waits only for "Try again".
        await nextTryAgain();
        // Updated data is not updated again: the next start is a plain one.
        if (changed) kind = 'start';
        step = total = null;
      } finally {
        if (delay) clearTimeout(delay);
        delay = null;
      }
    }
  } finally {
    stopListening();
  }
}
