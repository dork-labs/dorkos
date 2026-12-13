/**
 * The data update's "Still updating" reminder, on its own thread.
 *
 * The CLI runs the server in its own process, and parts of the data update (the
 * backup, the step 3 reads) hold the main thread for a minute or more. A timer
 * on the main thread can't fire then, so the reminder runs in a worker thread
 * that sleeps on `Atomics.wait` and writes straight to the file descriptor with
 * `fs.writeSync`: a worker's `process.stdout` is relayed through the main
 * thread, which is the thread that is stuck.
 *
 * The worker is inline (`eval: true`), so no extra file has to ship beside the
 * CLI bundle. Its one dependency, `formatElapsed`, is a self-contained pure
 * function and goes in as source; `update-reminder.test.ts` pins its output.
 *
 * @module lib/update-reminder
 */
import { Worker } from 'node:worker_threads';
import { formatElapsed } from '../../server/lib/format-duration.js';

/** Index of the running flag in the shared state: 1 while the reminder may print. */
const RUNNING = 0;
/** Index of the write lock: 1 while one thread is writing or stopping. */
const LOCK = 1;

/**
 * The worker's code. It sleeps until the next whole interval since the update
 * started, then writes one line under the lock, only while still running.
 * Sleeping on the running flag lets `stop` wake it at once.
 */
const WORKER_SOURCE = `'use strict';
const { workerData } = require('node:worker_threads');
const { writeSync } = require('node:fs');
const formatElapsed = (${formatElapsed.toString()});
const { state, fd, startedAt, intervalMs } = workerData;
const flags = new Int32Array(state);
const pause = new Int32Array(new SharedArrayBuffer(4));
const lock = () => {
  while (Atomics.compareExchange(flags, ${LOCK}, 0, 1) !== 0) Atomics.wait(flags, ${LOCK}, 1, 5);
};
const unlock = () => {
  Atomics.store(flags, ${LOCK}, 0);
  Atomics.notify(flags, ${LOCK});
};
// A full pipe says EAGAIN: wait a little, then drop the line rather than hold the lock.
const writeLine = (line) => {
  let buffer = Buffer.from(line);
  for (let tries = 0; buffer.length > 0 && tries < 20; tries++) {
    try {
      buffer = buffer.subarray(writeSync(fd, buffer));
    } catch (error) {
      if (error && error.code !== 'EAGAIN') return;
      Atomics.wait(pause, 0, 0, 10);
    }
  }
};
let next = 1;
while (Atomics.load(flags, ${RUNNING}) === 1) {
  const wait = startedAt + next * intervalMs - Date.now();
  if (wait > 0) {
    Atomics.wait(flags, ${RUNNING}, 1, wait);
    continue;
  }
  const elapsedMs = Date.now() - startedAt;
  lock();
  if (Atomics.load(flags, ${RUNNING}) === 1) {
    writeLine('  Still updating \\u00b7 ' + formatElapsed(elapsedMs) + '\\n');
  }
  unlock();
  next = Math.floor(elapsedMs / intervalMs) + 1;
}
`;

/** What the reminder needs to know. */
export interface UpdateReminderOptions {
  /** The file descriptor to write to; 1 is stdout. */
  fd: number;
  /** When the update started, in `Date.now()` milliseconds. */
  startedAt: number;
  /** How often to remind, in milliseconds. */
  intervalMs: number;
}

/**
 * Start printing `  Still updating · <elapsed>` every `intervalMs` of the
 * update, from a worker thread that keeps going while the main thread is busy.
 *
 * A line from the worker and a line from the main thread never mix: each is one
 * `write` of a short line, which a terminal or pipe takes whole. The worker
 * never keeps the process alive.
 *
 * @param options - Where to write, when the update started, and how often.
 * @returns Stops the reminder. Once it returns, the worker writes nothing more,
 *   so a line printed next is the last word. Calling it again does nothing.
 */
export function startUpdateReminder(options: UpdateReminderOptions): () => void {
  const flags = new Int32Array(new SharedArrayBuffer(8));
  Atomics.store(flags, RUNNING, 1);
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { state: flags.buffer, ...options },
    stdout: false,
    stderr: false,
  });
  worker.unref();
  // A reminder that can't run is not worth stopping DorkOS over.
  worker.on('error', () => {});
  return () => {
    // Take the lock so a line the worker is writing finishes first, and none starts after.
    while (Atomics.compareExchange(flags, LOCK, 0, 1) !== 0) Atomics.wait(flags, LOCK, 1, 5);
    Atomics.store(flags, RUNNING, 0);
    Atomics.store(flags, LOCK, 0);
    Atomics.notify(flags, LOCK);
    Atomics.notify(flags, RUNNING);
  };
}
