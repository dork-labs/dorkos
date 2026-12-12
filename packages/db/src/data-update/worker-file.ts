/**
 * The data update worker's file name, in a module with no imports so the CLI's
 * and the desktop app's build scripts can import it from source and emit the
 * worker under the name the server resolves (`run.ts`).
 *
 * @module data-update/worker-file
 */

/** The worker's file name in shipped builds, beside the server bundle. */
export const DATA_UPDATE_WORKER_FILE = 'data-update-worker.mjs';
