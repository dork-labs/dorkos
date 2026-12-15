/**
 * The CLI's startup watchdog (startup freeze, item 66).
 *
 * Loading the server bundle once hung forever on about 1 cold boot in 17: a
 * native lock in Node's crypto deadlocked the main thread, with no output and
 * no error. A thread that is stuck runs no timers, so the watch runs on its
 * own worker thread. If the server has not finished loading in
 * {@link STARTUP_IMPORT_LIMIT_MS} and the process has gone idle, it writes an
 * error to the terminal and to `dorkos.log`, starts DorkOS again in a fresh
 * process, and ends the stuck one when that one exits. A retry that also hangs
 * is stopped, not retried again. If the first load finishes after all, it
 * keeps the start and the retry is stopped.
 *
 * The stuck process always ends by SIGKILL (exit status 137), whatever the
 * retry's own status: a worker thread cannot end its process with a chosen
 * code, and the main thread is the one that is stuck.
 *
 * It watches only the load. Opening the database and data updates come after
 * it, and on a big install they take minutes for good reasons. `pnpm dev` runs
 * the server from source, without the bundle fix or this watchdog.
 *
 * @module lib/startup-watchdog
 */
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { childEnvironment } from '@dorkos/shared/child-environment';

/** How long loading the server may take before the watchdog looks closer. */
const STARTUP_IMPORT_LIMIT_MS = 60_000;

/**
 * Past the limit, the load counts as stuck only once the whole process used
 * under 1% of one core for this long. Slow loading (a cold disk, a busy
 * machine) keeps the CPU busy; a deadlock uses none.
 */
const IDLE_WINDOW_MS = 10_000;

/** Past this, the watchdog acts however busy the process is. */
const STARTUP_IMPORT_CAP_MS = 10 * 60_000;

/** Set on the retry, to the stuck process's id, so the retry never retries. */
const STARTUP_RETRY_ENV = 'DORKOS_STARTUP_RETRY_OF';

/** What the watchdog's worker needs. Plain data: it crosses to the thread. */
interface WatchdogData {
  limitMs: number;
  idleWindowMs: number;
  /** CPU time (µs) under which an idle window counts as stuck. */
  idleCpuMicros: number;
  capMs: number;
  logFile: string;
  pid: number;
  /** How to start DorkOS again, or null on a retry. */
  retry: { execPath: string; args: string[]; env: Record<string, string> } | null;
}

/**
 * The worker's code, as a string so the CLI stays one file. It uses nothing
 * from the crypto module, which is what hangs.
 */
const WATCHDOG_SOURCE = `
const { workerData, parentPort } = require('node:worker_threads');
const { appendFileSync, mkdirSync, writeSync } = require('node:fs');
const { dirname } = require('node:path');
const { spawn } = require('node:child_process');
const { limitMs, idleWindowMs, idleCpuMicros, capMs, logFile, pid, retry } = workerData;
const started = Date.now();
const end = () => { try { process.kill(pid, 'SIGKILL'); } catch {} };
// Whole-process CPU time, sampled so the last idle window can be measured.
const cpu = () => { const u = process.cpuUsage(); return u.user + u.system; };
const samples = [{ at: started, used: cpu() }];
let child = null;
const sampler = setInterval(() => {
  const now = Date.now();
  samples.push({ at: now, used: cpu() });
  while (samples.length > 1 && samples[1].at <= now - idleWindowMs) samples.shift();
  if (now - started < limitMs) return;
  // A deadlocked process burns no CPU; one that is slow to load keeps busy.
  const idle = now - samples[0].at >= idleWindowMs &&
    samples[samples.length - 1].used - samples[0].used < idleCpuMicros;
  if (idle || now - started >= capMs) giveUp(now - started);
}, Math.max(50, Math.floor(idleWindowMs / 5)));
function giveUp(waitedMs) {
  clearInterval(sampler);
  const msg = 'DorkOS did not finish loading in ' + Math.round(waitedMs / 1000) + ' s. ' +
    (retry ? 'Starting it again.' : 'It was stopped after one retry.');
  try { writeSync(2, '\\n' + msg + '\\n'); } catch {}
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, JSON.stringify({
      level: 'error', time: new Date().toISOString(), msg, tag: 'startup', pid,
    }) + '\\n');
  } catch {}
  if (!retry) return end();
  child = spawn(retry.execPath, retry.args, { stdio: 'inherit', env: retry.env });
  child.on('exit', end);
  child.on('error', end);
}
parentPort.once('message', () => {
  clearInterval(sampler);
  // Loaded after all: this process keeps the start, and the retry goes.
  if (child) {
    child.removeAllListeners('exit');
    child.removeAllListeners('error');
    child.on('error', () => {});
    child.kill('SIGTERM');
  }
  parentPort.close();
});
`;

/** Options for {@link loadServerWatched}. */
export interface LoadServerWatchedOptions {
  /** The data directory; the log line goes to its `logs/dorkos.log`. */
  dorkHome: string;
  /** Overrides {@link STARTUP_IMPORT_LIMIT_MS}, for tests. */
  limitMs?: number;
  /** Overrides the 10-minute cap, for tests. */
  capMs?: number;
}

/**
 * Load the server under the watchdog.
 *
 * @param load - Loads the server module (the CLI's `import('../server/index.js')`).
 * @param options - Where to log, and the limit.
 * @returns What `load` resolves to.
 */
export async function loadServerWatched<T>(
  load: () => Promise<T>,
  options: LoadServerWatchedOptions
): Promise<T> {
  // The live process environment, not the parsed env.ts: the marker is read
  // and removed before the server sees it.
  /* eslint-disable no-restricted-syntax */
  const retryOf = process.env[STARTUP_RETRY_ENV];
  if (retryOf) {
    // Not handed to the server, its agents or their tools.
    delete process.env[STARTUP_RETRY_ENV];
    endWithStuckParent(Number(retryOf));
  }
  const limitMs = options.limitMs ?? STARTUP_IMPORT_LIMIT_MS;
  const idleWindowMs = Math.min(IDLE_WINDOW_MS, limitMs);
  const data: WatchdogData = {
    limitMs,
    idleWindowMs,
    // 1% of one core over the window, in microseconds.
    idleCpuMicros: idleWindowMs * 10,
    capMs: options.capMs ?? STARTUP_IMPORT_CAP_MS,
    logFile: path.join(options.dorkHome, 'logs', 'dorkos.log'),
    pid: process.pid,
    retry: retryOf
      ? null
      : {
          execPath: process.execPath,
          args: [...process.execArgv, ...process.argv.slice(1)],
          // DorkOS starting itself again: the whole environment, as for a restart.
          env: childEnvironment('self-restart', {
            set: { [STARTUP_RETRY_ENV]: String(process.pid) },
          }),
        },
  };
  /* eslint-enable no-restricted-syntax */
  const watchdog = new Worker(WATCHDOG_SOURCE, { eval: true, workerData: data });
  watchdog.unref();
  try {
    return await load();
  } finally {
    watchdog.postMessage('loaded');
  }
}

/**
 * On a retry, stop when the stuck process is gone. Something that stopped it
 * (a service manager, a terminal closing) meant to stop DorkOS, and the retry
 * is DorkOS now. SIGTERM runs the server's own shutdown on macOS and Linux;
 * on Windows it ends the process at once.
 *
 * @param parentPid - The stuck process.
 */
function endWithStuckParent(parentPid: number): void {
  if (!Number.isInteger(parentPid) || parentPid <= 0) return;
  const check = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch (err) {
      // EPERM means a process lives there, just not ours to signal.
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return;
      clearInterval(check);
      process.kill(process.pid, 'SIGTERM');
    }
  }, 2_000);
  check.unref();
}
