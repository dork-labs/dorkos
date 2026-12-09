/**
 * Room for one more heavy job than the slot count, while memory allows.
 *
 * One slot at a time left agents waiting hours on a machine with memory to
 * spare (Dec 8-9, 2026). So once every slot is taken, the first job in line may
 * still start, up to {@link ROOMY_MAX_RUNNING} running in all, while ALL of
 * these hold:
 *
 * - free memory is at least {@link ROOMY_FREE_MIN_PERCENT}% and swap in use is
 *   under {@link ROOMY_SWAP_MAX_MB} MB: the same numbers the repo's order line
 *   lets its second label start by (`order_second_ok` in
 *   `scripts/lib/heavy-order.sh`, `local.heavy_second_*` in `ci/config.yaml`);
 * - the newest running job started at least {@link ROOMY_SETTLE_MS} ago, so the
 *   reading has seen what it uses before the next one joins;
 * - the load is under `maxLoad` (the queue checks that before anything else).
 *
 * A reading that cannot be had means no room. Free memory comes from macOS's own
 * `memory_pressure -Q` and swap from `sysctl vm.swapusage`; elsewhere from
 * `os.freemem()` over `os.totalmem()`, with swap unknown. macOS's `os.freemem()`
 * counts free pages only (it compresses, so that figure is always low), which is
 * why it is only the fallback there. Neither command prints a process or a
 * command line.
 *
 * @module services/core/load-gate/memory-room
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';

/** The most heavy jobs that run at once by this rule; a larger slot setting still wins. */
export const ROOMY_MAX_RUNNING = 3;
/** Free memory, in percent, at or above which one more job may start. */
export const ROOMY_FREE_MIN_PERCENT = 40;
/** Swap in use, in MB, under which one more job may start. */
export const ROOMY_SWAP_MAX_MB = 12_288;
/** How long the newest running job has run before memory is read for the next one. */
export const ROOMY_SETTLE_MS = 60_000;

/** How much memory this machine has to spare right now. */
export interface MemoryReading {
  /** Free memory, as a percentage of all of it. */
  freePercent: number;
  /** Swap in use, in MB, or `null` where it cannot be read. */
  swapUsedMb: number | null;
}

/** How long one reading command may take before it counts as unanswered. */
const READ_TIMEOUT_MS = 2_000;
/** A fixed path and the C locale, so the printed words are the ones parsed here. */
const READ_ENV = { PATH: '/bin:/usr/bin:/usr/sbin:/sbin', LC_ALL: 'C' };
const MB_PER_GB = 1_024;

/**
 * The free percentage `memory_pressure -Q` prints.
 *
 * @param printed - What it printed.
 * @returns The percentage, or `null` when the line is not there.
 */
export function parseMemoryPressure(printed: string): number | null {
  const match = /free percentage:\s*(\d+(?:\.\d+)?)%/.exec(printed);
  return match ? Number(match[1]) : null;
}

/**
 * The swap in use `sysctl -n vm.swapusage` prints (`total = 2048.00M  used = 1234.56M ...`).
 *
 * @param printed - What it printed.
 * @returns Swap in use in MB, or `null` when the field is not there.
 */
export function parseSwapUsed(printed: string): number | null {
  const match = /used = (\d+(?:\.\d+)?)([MG])/.exec(printed);
  if (!match) return null;
  return match[2] === 'G' ? Number(match[1]) * MB_PER_GB : Number(match[1]);
}

/** One command's output, or `null` when it fails or takes too long. */
function run(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: READ_TIMEOUT_MS,
      env: READ_ENV,
    });
  } catch {
    return null;
  }
}

/** Free memory from what Node knows, with swap unknown; `null` when it makes no sense. */
function nodeReading(): MemoryReading | null {
  const total = os.totalmem();
  return total > 0 ? { freePercent: (os.freemem() / total) * 100, swapUsedMb: null } : null;
}

/**
 * This machine's memory now: macOS's own readers there, Node's figures elsewhere.
 *
 * @returns The reading, or `null` when none can be had.
 */
export function readSystemMemory(): MemoryReading | null {
  if (process.platform !== 'darwin') return nodeReading();
  const pressure = run('memory_pressure', ['-Q']);
  const free = pressure === null ? null : parseMemoryPressure(pressure);
  const swap = run('sysctl', ['-n', 'vm.swapusage']);
  const swapUsedMb = swap === null ? null : parseSwapUsed(swap);
  // macOS without its readers: no room, rather than Node's always-low free pages.
  return free === null || swapUsedMb === null ? null : { freePercent: free, swapUsedMb };
}

/**
 * Whether one more heavy job may start beside the ones running. Memory is read
 * only when nothing cheaper has already said no.
 *
 * @param readMemory - Reads the machine's memory now.
 * @param runningSince - When each running job took its slot, in ms since the epoch.
 * @param now - The time now, in ms since the epoch.
 */
export function roomForAnother(
  readMemory: () => MemoryReading | null,
  runningSince: readonly number[],
  now: number
): boolean {
  if (runningSince.length >= ROOMY_MAX_RUNNING) return false;
  if (runningSince.some((since) => now - since < ROOMY_SETTLE_MS)) return false;
  const reading = readMemory();
  if (reading === null || reading.freePercent < ROOMY_FREE_MIN_PERCENT) return false;
  return reading.swapUsedMb === null || reading.swapUsedMb < ROOMY_SWAP_MAX_MB;
}
