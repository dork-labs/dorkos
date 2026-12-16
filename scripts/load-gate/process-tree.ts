/**
 * What the repo's turn in the app's line reads from the process table
 * (`scripts/load-gate/turn.ts`): this run's ancestors, and whether the job it
 * runs has gone idle.
 *
 * Both come from one `ps -A` call that asks for pids, parents and CPU time only,
 * never a command line, and signals nothing.
 *
 * ## An idle holder gives its slot back
 *
 * On Dec 8-9, 2026 a demo held the machine's one heavy-job slot for four hours,
 * the hard cap, while builders waited behind it. A job whose whole process tree
 * has used next to no CPU (under {@link IDLE_CPU_SHARE} of one core) for
 * {@link IDLE_MINUTES} minutes is not a heavy job any more, so its turn gives the
 * slot back ({@link idleWatcher}). The job itself is never stopped or signalled:
 * it keeps running, outside the line, and if it gets busy again the turn says so
 * once (it does not queue again: its own tree already counts as holding a slot,
 * `DORKOS_HEAVY_SLOT_HELD`, so it never waits). "Next to no" rather than none,
 * because an idle server's timers still tick. Jobs whose work runs outside their
 * own tree are left out ({@link IDLE_EXEMPT_JOBS}).
 *
 * @module scripts/load-gate/process-tree
 */
import { execFileSync } from 'node:child_process';

/** How long a job's tree may stay idle before its turn gives the slot back. */
export const IDLE_MINUTES = 10;
/** The share of one core under which a tree counts as idle: 1%, or 6 CPU-seconds in 10 min. */
const IDLE_CPU_SHARE = 0.01;
/** How often the tree's CPU time is read: once a minute, or a tenth of a shorter idle window. */
const IDLE_SAMPLE_MS = 60_000;
/**
 * Programs whose work runs in another process tree: `docker build` hands the build to the
 * Docker daemon, so the client this turn started sits idle while the machine works hard.
 */
export const IDLE_EXEMPT_JOBS: ReadonlySet<string> = new Set(['docker', 'docker-compose']);

/** How a tree did over its latest reading: idle for a whole window, a burst of work, or neither. */
export type IdleState = 'idle' | 'working' | 'quiet';
const MAX_ANCESTORS = 64;
const PS_TIMEOUT_MS = 5_000;
const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3_600;
const SECONDS_PER_DAY = 86_400;

/** One row of the process table: a pid's parent and the CPU it has used, in seconds. */
interface ProcessRow {
  /** The parent's pid. */
  ppid: number;
  /** User and system CPU time used so far, in seconds. */
  cpuSeconds: number;
}

/**
 * CPU time as `ps -o time` prints it: macOS `MMM:SS.cc`, Linux `[DD-]HH:MM:SS`.
 *
 * @param text - One `time` field.
 * @returns Seconds, or `null` when it is not that shape.
 * @internal Exported for testing.
 */
export function parseCpuTime(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d+):(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/.exec(text.trim());
  if (!match) return null;
  const [, days, first, second, third] = match;
  const dayPart = days === undefined ? 0 : Number(days) * SECONDS_PER_DAY;
  // Three parts are hours, minutes and seconds; two are minutes and seconds.
  if (third !== undefined) {
    return (
      dayPart +
      Number(first) * SECONDS_PER_HOUR +
      Number(second) * SECONDS_PER_MINUTE +
      Number(third)
    );
  }
  return dayPart + Number(first) * SECONDS_PER_MINUTE + Number(second);
}

/**
 * Each pid's row, from `ps -A -o pid=,ppid=` output, with `,time=` when asked
 * for (a row without it uses no CPU as far as this knows).
 *
 * @param psOutput - What `ps` printed: `pid ppid [time]` per line.
 * @internal Exported for testing.
 */
export function processTable(psOutput: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)(?:\s+(\S+))?\s*$/.exec(line);
    if (!match) continue;
    const cpuSeconds = match[3] === undefined ? 0 : parseCpuTime(match[3]);
    if (cpuSeconds !== null) rows.set(Number(match[1]), { ppid: Number(match[2]), cpuSeconds });
  }
  return rows;
}

/**
 * Each pid's parent, from `ps -A -o pid=,ppid=` output.
 *
 * @param psOutput - What `ps` printed: one `pid ppid` pair per line.
 * @internal Exported for testing.
 */
export function parentMap(psOutput: string): Map<number, number> {
  return parentsOf(processTable(psOutput));
}

/** Each pid's parent, from a process table. */
function parentsOf(table: ReadonlyMap<number, ProcessRow>): Map<number, number> {
  return new Map([...table].map(([pid, row]) => [pid, row.ppid]));
}

/**
 * Every ancestor of a process, nearest first, or `null` when the chain cannot be
 * followed to the top (a pid `ps` did not list, or more than {@link MAX_ANCESTORS}).
 *
 * @param parent - The process's own parent, where the walk starts.
 * @param parents - Each pid's parent.
 * @internal Exported for testing.
 */
export function ancestorsFrom(
  parent: number,
  parents: ReadonlyMap<number, number>
): Set<number> | null {
  const found = new Set<number>();
  let at = parent;
  while (at > 1) {
    if (found.has(at) || found.size >= MAX_ANCESTORS) return null;
    found.add(at);
    const next = parents.get(at);
    if (next === undefined) return null;
    at = next;
  }
  return found;
}

/**
 * The CPU time of a process and every descendant, by pid.
 *
 * @param root - The tree's top process.
 * @param table - The process table.
 * @returns Seconds used by each pid in the tree, or `null` when `root` is not listed.
 * @internal Exported for testing.
 */
export function treeCpu(
  root: number,
  table: ReadonlyMap<number, ProcessRow>
): Map<number, number> | null {
  if (!table.has(root)) return null;
  const children = new Map<number, number[]>();
  for (const [pid, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), pid]);
  const tree = new Map<number, number>();
  const next = [root];
  while (next.length > 0) {
    const pid = next.pop()!;
    if (tree.has(pid)) continue;
    tree.set(pid, table.get(pid)!.cpuSeconds);
    next.push(...(children.get(pid) ?? []));
  }
  return tree;
}

/** The process table from one `ps` call; `null` when it cannot be read. */
function readTable(columns: string): Map<number, ProcessRow> | null {
  try {
    const out = execFileSync('ps', ['-A', '-o', columns], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: PS_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: { PATH: '/bin:/usr/bin', LC_ALL: 'C' },
    });
    return processTable(out);
  } catch {
    return null;
  }
}

/**
 * Every ancestor of the process whose parent is `parent`, from one `ps` call;
 * `null` when unreadable.
 *
 * @param parent - The process's own parent.
 */
export function readAncestors(parent: number): Set<number> | null {
  const table = readTable('pid=,ppid=');
  return table === null ? null : ancestorsFrom(parent, parentsOf(table));
}

/**
 * Tells, reading by reading, when a process tree has gone idle (it did less than
 * an allowance of CPU work over a whole window) or did a burst of work (more than
 * the allowance within one). Each verdict starts a new window, so slow ticking
 * never adds up to a burst across windows. Work is what each pid used since
 * the last reading; a pid seen for the first time (or whose time went down: a
 * new process under a reused pid) counts with everything it has used. A reading
 * that could not be had starts the window again, so an unknown never evicts.
 * @internal Exported for testing.
 */
export class IdleWatch {
  private last = new Map<number, number>();
  private quietSince: number | undefined;
  private quietWork = 0;

  /**
   * Make a watch.
   *
   * @param idleMs - How long the tree must stay idle.
   * @param allowanceSeconds - The CPU work allowed in that time; defaults to {@link IDLE_CPU_SHARE} of it.
   */
  constructor(
    private readonly idleMs: number,
    private readonly allowanceSeconds = (idleMs / MS_PER_SECOND) * IDLE_CPU_SHARE
  ) {}

  /**
   * Take one reading.
   *
   * @param at - When it was taken, in ms.
   * @param tree - Seconds used by each pid in the tree, or `null` when unreadable.
   * @returns `idle` once a whole window passed under the allowance, `working` when this reading
   *   took the window past it, `quiet` otherwise (the first reading and unreadable ones too).
   */
  observe(at: number, tree: ReadonlyMap<number, number> | null): IdleState {
    if (tree === null) {
      this.quietSince = undefined;
      return 'quiet';
    }
    let work = 0;
    for (const [pid, cpu] of tree) {
      const before = this.last.get(pid);
      work += before === undefined || cpu < before ? cpu : cpu - before;
    }
    const first = this.quietSince === undefined;
    this.last = new Map(tree);
    const burst = !first && this.quietWork + work > this.allowanceSeconds;
    this.quietWork += work;
    const idle = !first && !burst && at - this.quietSince! >= this.idleMs;
    if (first || burst || idle) {
      this.quietSince = at;
      this.quietWork = 0;
    }
    return burst ? 'working' : idle ? 'idle' : 'quiet';
  }
}

/**
 * A check to call on every beat of a turn: how the job's tree did, judged over
 * windows of `idleMs` ({@link IdleWatch}). It reads the table at most once a
 * sample period, and never while the job has no pid yet (`quiet` in between).
 *
 * @param rootPid - The job's own pid, once it has one.
 * @param idleMs - How long the tree must stay idle.
 * @param readTree - Reads a tree's CPU; the real process table by default.
 */
export function idleWatcher(
  rootPid: () => number | undefined,
  idleMs: number,
  readTree: (root: number) => Map<number, number> | null = (root) => {
    const table = readTable('pid=,ppid=,time=');
    return table === null ? null : treeCpu(root, table);
  }
): (now: number) => IdleState {
  const watch = new IdleWatch(idleMs);
  const every = Math.min(IDLE_SAMPLE_MS, idleMs / 10);
  let nextSample = Number.NEGATIVE_INFINITY;
  return (now) => {
    const root = rootPid();
    if (root === undefined || now < nextSample) return 'quiet';
    nextSample = now + every;
    return watch.observe(now, readTree(root));
  };
}
