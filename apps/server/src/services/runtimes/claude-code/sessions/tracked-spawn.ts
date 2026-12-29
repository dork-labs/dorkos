/**
 * The spawn seam that writes a warm process into the ledger the moment it
 * exists (DOR-1310).
 *
 * ## Why the SDK's seam rather than watching our own children
 *
 * The property this has to hold is "a warm subprocess never outlives the DorkOS
 * server that started it, even through a SIGKILL". A SIGKILL lands at an
 * arbitrary instant, so any scheme that notices a process AFTER it was spawned —
 * a periodic sweep of our own child processes, a snapshot taken when the pump
 * reaches `warm` — has a window in which a process exists and nothing has
 * written it down. A process spawned inside that window is exactly the orphan
 * the sweep was built to prevent.
 *
 * `Options.spawnClaudeCodeProcess` is the SDK's documented extension point and
 * it closes the window outright: we are handed the child synchronously, and the
 * ledger write is synchronous too, so the record exists before the pid is
 * returned to the SDK.
 *
 * ## Scoped to warm processes only
 *
 * This is injected in `pump-launch.ts`, not in the shared option resolver, so
 * only the PERSISTENT pump path takes it. The resume-per-message path spawns a
 * process that dies with its turn, has nothing to orphan, and keeps the SDK's
 * own local spawn byte for byte.
 *
 * ## What taking the seam costs, and what is given back
 *
 * The SDK's built-in spawn also pumps the child's stderr into the tail it
 * quotes in exit errors, and delays its `exit` event until stderr has drained.
 * A custom spawner gets neither — and, worse, a piped stderr nobody reads fills
 * its 64 KB buffer and BLOCKS the child. So this drains stderr itself, keeps
 * the same kind of bounded tail, and logs it when the child exits badly. The
 * one thing genuinely lost is the `--debug-file` argument the SDK passes to the
 * CLI when its own debug logging is enabled, which it skips whenever a custom
 * spawner is set; the SDK-side debug log is unaffected.
 *
 * @module services/runtimes/claude-code/sessions/tracked-spawn
 */
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { logger } from '../../../../lib/logger.js';
import type { WarmProcessLedger } from './warm-process-ledger.js';

/** How much of the child's stderr is kept to explain a bad exit. */
const STDERR_TAIL_LIMIT = 4096;

/** How many more times a record that failed at spawn is tried, and how far apart. */
const RECORD_RETRIES = 5;
const RECORD_RETRY_MS = 1_000;

/**
 * Try again to write down a child whose record failed at spawn.
 *
 * The usual failure is a `ps` that timed out on a loaded machine, or a disk
 * that was full for a moment. Giving up there left a process the next boot
 * could not see, which then ran beside the chat that boot woke (DOR-3049).
 *
 * Only while the child lives: once it has exited, its pid can be handed to
 * somebody else's process, and a record naming that one is the single thing
 * the ledger must never hold. Node sets `exitCode` or `signalCode` the moment
 * it reaps the child, before any timer can run, so the check cannot be beaten.
 *
 * @param ledger - Where the pid is written down
 * @param child - The process, asked whether it is still running
 * @param pid - Its pid
 * @param left - Tries remaining
 */
function recordWhileAlive(
  ledger: WarmProcessLedger,
  child: ChildProcess,
  pid: number,
  left = RECORD_RETRIES
): void {
  if (left === 0) return;
  const timer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (!ledger.record(pid)) recordWhileAlive(ledger, child, pid, left - 1);
  }, RECORD_RETRY_MS);
  timer.unref?.();
}

/**
 * Run a caller's spawn or exit callback so that it can never throw into the
 * spawn path every warm launch shares. Only the error's name is logged.
 *
 * @param callback - The callback, or nothing
 * @param when - Which moment it was for, for the log
 * @returns What the callback returned, or `undefined` when it threw or was absent
 */
function guarded<T>(callback: (() => T) | undefined, when: 'spawn' | 'exit'): T | undefined {
  try {
    return callback?.();
  } catch (error) {
    logger.warn('[tracked-spawn] a process lifecycle callback failed', {
      when,
      error: error instanceof Error ? error.name : 'unknown',
    });
    return undefined;
  }
}

/**
 * Build the `spawnClaudeCodeProcess` a warm launch runs through.
 *
 * @param ledger - Where the spawned pid is written down, synchronously, before
 *   the child is handed back to the SDK
 * @param onSpawn - Told when a child is spawned, and its pid; returns what to tell when THAT
 *   child exits, however it ends: a crash, a kill, a `close()`. What the process
 *   held that outlives it (a heavy-job slot, DOR-4209) is given back there,
 *   since a dead process runs no hook. Neither call may break the spawn or the
 *   exit: a throw is logged and dropped.
 */
export function createTrackedSpawn(
  ledger: WarmProcessLedger,
  onSpawn?: (pid: number | undefined) => () => void
): (opts: SpawnOptions) => SpawnedProcess {
  return ({ command, args, cwd, env, signal }) => {
    const child = spawn(command, args, {
      cwd,
      env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    // Before anything else can happen to it. A pid we hold but have not
    // recorded is precisely the orphan this module exists to prevent.
    const pid = child.pid;
    if (pid !== undefined && !ledger.record(pid)) recordWhileAlive(ledger, child, pid);
    const onExit = guarded(onSpawn && (() => onSpawn(pid)), 'spawn');

    // The DATA handler is the load-bearing one: it is what puts stderr into
    // flowing mode. Without it the pipe fills at 64 KB and the child BLOCKS
    // forever on its next write to stderr. `StringDecoder` rather than
    // `chunk.toString()` because a chunk boundary can fall in the middle of a
    // multi-byte character, which would otherwise corrupt the tail.
    const decoder = new StringDecoder('utf8');
    let stderrTail = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + decoder.write(chunk)).slice(-STDERR_TAIL_LIMIT);
    });
    // Separate concern: a read error on the pipe would otherwise be emitted as
    // an unhandled 'error' event, which throws. Swallowed because losing the
    // diagnostic tail must never take the process down with it.
    child.stderr?.on('error', () => {});

    // Once, on exit or on a spawn that never started: an ENOENT emits only
    // `error`, and what the process was given must still come back.
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      guarded(onExit, 'exit');
    };
    child.once('error', () => {
      if (child.pid === undefined) end();
    });

    child.once('exit', (code, exitSignal) => {
      if (pid !== undefined) ledger.forget(pid);
      end();
      if (code === 0 || code === null) return;
      logger.warn('[tracked-spawn] a warm agent process exited badly', {
        pid,
        code,
        signal: exitSignal,
        stderr: stderrTail.trim().slice(-STDERR_TAIL_LIMIT),
      });
    });

    // The SDK's own contract says "ChildProcess already satisfies this
    // interface", and it does — the only mismatch is that `stdin`/`stdout` are
    // typed nullable because in general they depend on `stdio`. Both are pipes
    // here, so the cast asserts what the `stdio` two lines up already fixed.
    // Handing the real child over (rather than a projection of it) is what
    // keeps every other behaviour the SDK relies on exactly as it found it.
    return child as unknown as SpawnedProcess;
  };
}
