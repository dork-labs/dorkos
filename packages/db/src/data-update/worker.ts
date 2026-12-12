/**
 * The worker thread a data update runs in (`run.ts` starts it).
 *
 * The update is synchronous SQLite work that takes minutes on a big install.
 * Here, on its own thread and its own connection, it leaves the server's main
 * thread free to report progress and answer signals. Messages to the parent:
 * `ready` once this file has loaded, then `event` for each step, then exactly
 * one of `done` or `failed`.
 *
 * Shipped builds bundle this file on its own, as `data-update-worker.mjs`
 * beside the server bundle (`packages/cli/scripts/build.ts`).
 *
 * @module data-update/worker
 */
import { parentPort, workerData } from 'node:worker_threads';
import { DataUpdateFailedError, performDataUpdate, type DataUpdateRequest } from './perform.js';

const port = parentPort;
if (port) {
  port.postMessage({ type: 'ready' });
  try {
    const result = performDataUpdate(workerData as DataUpdateRequest, (event) =>
      port.postMessage({ type: 'event', event })
    );
    port.postMessage({ type: 'done', result });
  } catch (error) {
    const failure = DataUpdateFailedError.from(0, 0, error);
    port.postMessage({
      type: 'failed',
      step: failure.step,
      total: failure.total,
      message: failure.message,
      forOperator: failure.forOperator,
      migration: failure.migration,
    });
  }
}
