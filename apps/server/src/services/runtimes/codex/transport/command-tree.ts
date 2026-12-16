/**
 * Stop Codex background commands and everything they started (DOR-3844).
 *
 * `thread/backgroundTerminals/terminate` ends the command's process group.
 * Measured on Codex 0.163 (macOS, 2026-11-30), a grandchild that moved to its
 * own process group outlives that on every ending DorkOS chooses: Stop, the
 * four-hour ceiling, a pause or eviction, and server shutdown. Claude Code
 * ends the same shape.
 *
 * So before asking Codex, DorkOS lists the terminals (with their descendants
 * and start times) while they are alive. A terminal is the process Codex
 * reports as `osPid`; Codex 0.163 reports `null` there, so it is then each
 * direct child of the app-server, which is where Codex starts a command's
 * shell. After Codex answers and a grace, the terminals that died are the
 * ones it terminated, and only their listed descendants still running under
 * the same pid AND start time are ended. If more terminals died than Codex
 * said it terminated (one ended by itself in the same moment), nothing is
 * ended: DorkOS cannot tell whose leftovers are whose. Stops on one
 * app-server run one at a time for the same reason.
 *
 * What this never does: signal a process group, match a process by name or
 * command line, or touch a process that was not a descendant of a terminal
 * when it was listed. A pid freed and taken by a stranger has a different
 * start time and is left alone. A true daemon (its own group, already
 * re-parented away) is not a descendant and is out of scope ("it stops what it
 * can see was started by the chat").
 *
 * @module services/runtimes/codex/transport/command-tree
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { logger } from '../../../../lib/logger.js';
import type { CodexJsonRpcClient } from '../app-server/json-rpc-client.js';
import { childEnvironment } from '../../shared/runtime-environment-config.js';

const run = promisify(execFile);

/** How long survivors get after Codex's terminate, and again after SIGTERM. */
const COMMAND_TREE_GRACE_MS = 500;

/** The most processes one listing holds; a fork bomb cannot make it unbounded. */
const MAX_LISTED = 1_024;

/** One process as it was listed: its pid, when it started, and its terminal. */
interface ListedProcess {
  readonly pid: number;
  readonly startedAt: string;
  /** The terminal it descends from (itself, for a terminal). */
  readonly terminal: number;
}

/** The operating system's process table, as the walk uses it (tests fake it). */
export interface ProcessTable {
  /** The pids whose parent is `pid`; empty when there are none. */
  childrenOf(pid: number): Promise<number[]>;
  /** When `pid` started, or `undefined` when no such process runs. */
  startedAt(pid: number): Promise<string | undefined>;
  /** Send one signal to one pid; a gone process is not an error. */
  signal(pid: number, signal: NodeJS.Signals): void;
}

/** The real table: `pgrep -P` and `ps -o lstart=`, by pid only, never a command line. */
const systemProcessTable: ProcessTable = {
  async childrenOf(pid) {
    try {
      const { stdout } = await run('pgrep', ['-P', String(pid)], {
        timeout: 2_000,
        env: childEnvironment('codex', 'process-inspection', { LC_ALL: 'C' }),
      });
      return stdout.split('\n').filter(Boolean).map(Number);
    } catch {
      return []; // pgrep exits 1 when there are none.
    }
  },
  async startedAt(pid) {
    try {
      // The C locale keeps two readings of one process's `lstart` comparable.
      const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], {
        timeout: 2_000,
        env: childEnvironment('codex', 'process-inspection', { LC_ALL: 'C' }),
      });
      return stdout.trim() || undefined;
    } catch {
      return undefined; // ps exits 1 when the pid is gone.
    }
  },
  signal(pid, signal) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  },
};

/** The app-server a command runs in, as far as the walk needs it. */
export interface CommandHost {
  readonly client: Pick<CodexJsonRpcClient, 'request'>;
  /** The app-server's OS pid; without it nothing is listed. */
  readonly pid: number | undefined;
}

/** One background command: its thread and Codex's terminal id. */
export interface CommandRef {
  readonly threadId: string;
  readonly processId: string;
}

/**
 * What became of what the commands started, for the words a person and the
 * agent are given about the ending. Only `'none'` and `'ended'` may be told
 * as "stopped"; `'may-remain'` must be told as "some of it may still be
 * running".
 *
 * - `'none'`: listed, and nothing it started outlived the stop.
 * - `'ended'`: listed, and what outlived the stop was ended here.
 * - `'may-remain'`: DorkOS could not list it (no app-server pid, a failed
 *   read, Windows), or it bailed out (more commands ended than Codex
 *   stopped), so leftovers it cannot attribute may still run.
 */
export type LeftoverOutcome = 'none' | 'ended' | 'may-remain';

/** What one {@link stopCommands} did. */
export interface StopOutcome {
  /** Whether Codex said it terminated each command, in order. */
  readonly terminated: boolean[];
  /** What became of what they started. */
  readonly leftovers: LeftoverOutcome;
}

const queues = new Map<number, Promise<unknown>>();

/**
 * Terminate commands in one app-server through Codex, then end what they
 * started that outlived that. A terminate that throws counts as not
 * terminated; its error is rethrown only for a single command.
 *
 * @param host - The app-server.
 * @param commands - The commands to stop, all in `host`.
 * @param timeoutMs - Bound on each Codex request.
 * @param table - The process table (tests pass a fake).
 * @param graceMs - Each wait before a signal.
 * @returns Whether Codex terminated each command, and what became of what they started.
 */
export function stopCommands(
  host: CommandHost,
  commands: readonly CommandRef[],
  timeoutMs: number,
  table: ProcessTable = systemProcessTable,
  graceMs = COMMAND_TREE_GRACE_MS
): Promise<StopOutcome> {
  const key = host.pid ?? -1;
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => stopNow(host, commands, timeoutMs, table, graceMs));
  queues.set(key, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (queues.get(key) === next) queues.delete(key);
    });
  return next;
}

/**
 * Terminate many tracked commands, one {@link stopCommands} per app-server.
 *
 * @param tasks - The commands; one without a terminal id or a live host is skipped.
 * @param hostOf - The live app-server for a process key.
 * @param timeoutMs - Bound on each Codex request.
 * @param onStopped - Called for each command Codex said it terminated.
 * @returns The least certain {@link LeftoverOutcome} across the app-servers
 *   (`'may-remain'` too when a command's app-server was already gone).
 */
export async function stopTasks<T extends { processKey: string } & Partial<CommandRef>>(
  tasks: readonly T[],
  hostOf: (processKey: string) => CommandHost | undefined,
  timeoutMs: number,
  onStopped?: (task: T) => void
): Promise<LeftoverOutcome> {
  const keys = new Set(tasks.map((task) => task.processKey));
  const outcomes = await Promise.allSettled(
    [...keys].map(async (key): Promise<LeftoverOutcome> => {
      const host = hostOf(key);
      const mine = tasks.filter((t) => t.processKey === key && t.processId !== undefined);
      if (mine.length === 0) return 'none';
      if (!host) return 'may-remain';
      const refs = mine.map((t) => ({ threadId: t.threadId!, processId: t.processId! }));
      const { terminated, leftovers } = await stopCommands(host, refs, timeoutMs);
      mine.forEach((task, i) => terminated[i] && onStopped?.(task));
      return leftovers;
    })
  );
  const each = outcomes.map((o) => (o.status === 'fulfilled' ? o.value : 'may-remain'));
  return each.includes('may-remain') ? 'may-remain' : each.includes('ended') ? 'ended' : 'none';
}

async function stopNow(
  host: CommandHost,
  commands: readonly CommandRef[],
  timeoutMs: number,
  table: ProcessTable,
  graceMs: number
): Promise<StopOutcome> {
  const listed = await listTerminals(host, commands, timeoutMs, table).catch(() => undefined);
  const results = await Promise.allSettled(
    commands.map((command) =>
      host.client.request('thread/backgroundTerminals/terminate', command, { timeoutMs })
    )
  );
  const terminated = results.map((r) => r.status === 'fulfilled' && r.value.terminated);
  const swept = listed
    ? await endLeftovers(listed, terminated.filter(Boolean).length, table, graceMs)
    : 'may-remain';
  if (commands.length === 1 && results[0]!.status === 'rejected') throw results[0]!.reason;
  return {
    terminated,
    leftovers: swept === 'may-remain' ? swept : swept.length ? 'ended' : 'none',
  };
}

/**
 * The terminals and every descendant of each, with start times, read while
 * they are alive. `undefined` on Windows or without an app-server pid: then
 * nothing can be said about leftovers.
 */
async function listTerminals(
  host: CommandHost,
  commands: readonly CommandRef[],
  timeoutMs: number,
  table: ProcessTable
): Promise<ListedProcess[] | undefined> {
  if (process.platform === 'win32' || host.pid === undefined) return undefined;
  const osPids = await Promise.all(commands.map((c) => osPidOf(host.client, c, timeoutMs)));
  const terminals = osPids.every((pid) => pid !== undefined)
    ? (osPids as number[])
    : await table.childrenOf(host.pid);
  const listed: ListedProcess[] = [];
  for (const terminal of terminals) {
    const queue = [terminal];
    while (queue.length > 0 && listed.length < MAX_LISTED) {
      const pid = queue.shift()!;
      const startedAt = await table.startedAt(pid);
      if (startedAt === undefined) continue;
      listed.push({ pid, startedAt, terminal });
      queue.push(...(await table.childrenOf(pid)));
    }
  }
  return listed;
}

/**
 * After a grace, find the terminals that died; when there are no more of
 * them than Codex terminated, SIGTERM their listed descendants still running
 * with the same pid and start time, and after another grace SIGKILL each that
 * still is. Every signal is preceded by its own check.
 *
 * @param listed - The terminals and descendants, as listed before the stop.
 * @param terminated - How many commands Codex said it terminated.
 * @param table - The process table.
 * @param graceMs - Each wait.
 * @returns The pids it signalled, or `'may-remain'` when it bailed out.
 * @internal Exported for testing.
 */
export async function endLeftovers(
  listed: readonly ListedProcess[],
  terminated: number,
  table: ProcessTable,
  graceMs = COMMAND_TREE_GRACE_MS
): Promise<number[] | 'may-remain'> {
  if (listed.length === 0 || terminated === 0) return [];
  const running = async (among: readonly ListedProcess[]) => {
    const now = await Promise.all(among.map((proc) => table.startedAt(proc.pid)));
    return among.filter((proc, i) => now[i] === proc.startedAt);
  };
  await wait(graceMs);
  const terminals = listed.filter((proc) => proc.pid === proc.terminal);
  const alive = new Set((await running(terminals)).map((proc) => proc.pid));
  const died = new Set(terminals.filter((t) => !alive.has(t.pid)).map((t) => t.pid));
  if (died.size > terminated) {
    logger.info('[CodexAppServer] more commands ended than were stopped; left their leftovers', {
      died: died.size,
      terminated,
    });
    return 'may-remain';
  }
  const leftovers = await running(
    listed.filter((proc) => proc.pid !== proc.terminal && died.has(proc.terminal))
  );
  if (leftovers.length === 0) return [];
  for (const proc of leftovers) table.signal(proc.pid, 'SIGTERM');
  await wait(graceMs);
  for (const proc of await running(leftovers)) table.signal(proc.pid, 'SIGKILL');
  logger.info('[CodexAppServer] ended what a stopped background command left running', {
    count: leftovers.length,
  });
  return leftovers.map((proc) => proc.pid);
}

/** The terminal's OS pid, from Codex's own list; `undefined` when it gives none. */
async function osPidOf(
  client: Pick<CodexJsonRpcClient, 'request'>,
  command: CommandRef,
  timeoutMs: number
): Promise<number | undefined> {
  const listed = await client.request(
    'thread/backgroundTerminals/list',
    { threadId: command.threadId },
    { timeoutMs }
  );
  const terminal = (listed.data as Array<{ processId?: unknown; osPid?: unknown }>).find(
    (entry) => String(entry.processId) === command.processId
  );
  const pid = terminal?.osPid;
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 ? pid : undefined;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
