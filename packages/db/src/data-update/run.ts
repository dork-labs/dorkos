/**
 * Start a data update in a worker thread and relay what it reports.
 *
 * **Finding the worker.** Shipped builds bundle `worker.ts` on its own as
 * {@link DATA_UPDATE_WORKER_FILE}, beside the server bundle; everything in that
 * bundle shares one `import.meta.url`, so "beside this module" is beside the
 * bundle. Inside a packaged desktop app the unpacked twin outside `app.asar`
 * wins when there is one. In development (the server under `tsx`) there is no
 * bundle, so the worker is this folder's `worker.ts`, loaded through tsx: the
 * worker inherits the server's own `--import tsx`, or is given it.
 *
 * **When no worker can start** (the file is missing from a build, or it fails
 * before saying it is ready) the update still runs, on this thread, with a
 * warning. It is the same work; only the progress between steps stops flowing.
 * A worker that fails after it is ready is a failed update, never retried here.
 *
 * @module data-update/run
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DataUpdateFailedError,
  performDataUpdate,
  type DataUpdateEvent,
  type DataUpdateRequest,
  type DataUpdateResult,
  type MigrationPosition,
} from './perform.js';
import { DATA_UPDATE_WORKER_FILE } from './worker-file.js';

export { DATA_UPDATE_WORKER_FILE };

/** A worker file, and the flags it needs to load. */
interface WorkerEntry {
  file: string;
  execArgv?: string[];
}

/** The unpacked twin of a path inside an Electron `app.asar`, when it exists. */
function unpackedTwin(file: string): string {
  const unpacked = file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  return unpacked !== file && fs.existsSync(unpacked) ? unpacked : file;
}

/**
 * Where the worker is: the shipped bundle, or the source under tsx.
 *
 * @param moduleUrl - The module to look beside; this one by default.
 * @returns The worker, or null when this build has none.
 */
export function resolveDataUpdateWorker(moduleUrl: string = import.meta.url): WorkerEntry | null {
  const here = path.dirname(fileURLToPath(moduleUrl));
  const shipped = unpackedTwin(path.join(here, DATA_UPDATE_WORKER_FILE));
  if (fs.existsSync(shipped)) return { file: shipped };
  const source = path.join(here, 'worker.ts');
  if (!fs.existsSync(source)) return null;
  // Under `tsx` the worker inherits its loader; anywhere else (a test runner) it is given one.
  if (process.execArgv.some((arg) => /[\\/]tsx[\\/]/.test(arg))) return { file: source };
  try {
    const loader = pathToFileURL(createRequire(moduleUrl).resolve('tsx')).href;
    return { file: source, execArgv: ['--import', loader] };
  } catch {
    return null;
  }
}

/** Options for {@link runDataUpdate}. */
export interface RunDataUpdateOptions {
  /** Where to look for the worker; this module by default. */
  moduleUrl?: string;
  /** Told when the update has to run on this thread instead. */
  warn?: (message: string) => void;
  /**
   * Told once, when the worker says it is ready: from then on the update runs
   * off this thread, so this thread's timers keep firing. Never told when the
   * update falls back to this thread.
   */
  onWorkerReady?: () => void;
}

/** A message from `worker.ts`. */
type WorkerMessage =
  | { type: 'ready' }
  | { type: 'event'; event: DataUpdateEvent }
  | { type: 'done'; result: DataUpdateResult }
  | {
      type: 'failed';
      step: number;
      total: number;
      message: string;
      forOperator: boolean;
      migration?: MigrationPosition;
    };

/**
 * Run a data update in a worker thread, relaying each step as it happens.
 *
 * @param request - The database, backup folder and migrations
 * @param onEvent - Told as each step starts and ends; must not throw
 * @param options - Where to find the worker, and where to warn
 * @returns How it went, once the transaction has committed
 * @throws {DataUpdateFailedError} When a step fails; nothing is left changed.
 */
export function runDataUpdate(
  request: DataUpdateRequest,
  onEvent: (event: DataUpdateEvent) => void,
  options: RunDataUpdateOptions = {}
): Promise<DataUpdateResult> {
  const inThread = (reason: string): DataUpdateResult => {
    options.warn?.(`[DB] ${reason}, so the data update runs on the main thread`);
    return performDataUpdate(request, onEvent);
  };
  const entry = resolveDataUpdateWorker(options.moduleUrl);
  if (!entry) {
    return Promise.resolve().then(() => inThread('the data update worker is not in this build'));
  }
  return new Promise<DataUpdateResult>((resolve, reject) => {
    let settled = false;
    let ready = false;
    let step = 0;
    let total = 0;
    // The migration under way, so a worker that dies inside one still names it.
    let running: MigrationPosition | undefined;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      finish();
    };
    const fallBack = (reason: string) =>
      settle(() => {
        try {
          resolve(inThread(reason));
        } catch (error) {
          reject(error);
        }
      });
    let worker: Worker;
    try {
      worker = new Worker(entry.file, { workerData: request, execArgv: entry.execArgv });
    } catch (error) {
      fallBack(`the data update worker could not start (${String(error)})`);
      return;
    }
    worker.on('message', (message: WorkerMessage) => {
      switch (message.type) {
        case 'ready':
          ready = true;
          options.onWorkerReady?.();
          break;
        case 'event':
          if (message.event.type === 'step-start') {
            ({ step, total, migration: running } = message.event);
          } else running = undefined;
          onEvent(message.event);
          break;
        case 'done':
          settle(() => resolve(message.result));
          break;
        case 'failed': {
          const failure = new DataUpdateFailedError(
            message.step || step || 1,
            message.total || total || 1,
            message.message,
            message.forOperator,
            message.migration ?? running
          );
          settle(() => reject(failure));
          break;
        }
      }
    });
    worker.on('error', (error) => {
      if (!ready) fallBack(`the data update worker could not start (${error.message})`);
      else {
        settle(() => reject(DataUpdateFailedError.from(step || 1, total || 1, error, running)));
      }
    });
    worker.on('exit', (code) => {
      if (!ready) fallBack(`the data update worker stopped before it started (exit code ${code})`);
      const stopped = `The data update stopped unexpectedly (exit code ${code}).`;
      settle(() =>
        reject(new DataUpdateFailedError(step || 1, total || 1, stopped, false, running))
      );
    });
  });
}
