/**
 * Room for one more heavy job than the slot count, while memory allows.
 *
 * One slot at a time left agents waiting hours on a machine with memory to
 * spare (Dec 8-9, 2026). So once every slot is taken, the first job in line may
 * still start, up to {@link ROOMY_MAX_RUNNING} running in all, while ALL of
 * these hold:
 *
 * - free memory is at least {@link ROOMY_FREE_MIN_PERCENT}%;
 * - on macOS, the kernel's memory pressure level is normal
 *   (`kern.memorystatus_vm_pressure_level` is 1; 2 is warn, 4 is critical);
 * - free disk is at least {@link ROOMY_DISK_MIN_GB} GB, twice the usual floor,
 *   because two jobs fill the disk twice as fast;
 * - the newest running job started at least {@link ROOMY_SETTLE_MS} ago, so the
 *   reading has seen what it uses before the next one joins;
 * - the load is under `maxLoad` (the queue checks that before anything else).
 *
 * The free-memory and disk numbers are the repo order line's for its second
 * label (`local.heavy_second_free_min_pct` and `heavy_second_disk_min_gb` in
 * `ci/config.yaml`; a test holds them equal, and the repo's own heavy runs pass
 * the configured floor in). Where that line looks at swap used and its growth,
 * this reads the pressure level instead: one reading that needs no history. Swap
 * used on a Mac stays high long after the pressure that caused it (15.5 GB at
 * normal pressure on Dec 9), so a fixed limit on it shut this rule for good.
 *
 * A reading that cannot be had means no room. Free memory comes from macOS's own
 * `memory_pressure -Q`; elsewhere from `os.freemem()` over `os.totalmem()`, with
 * no pressure level. macOS's `os.freemem()` counts free pages only (it
 * compresses, so that figure is always low), which is why it is not used there.
 * Free disk is the volume holding the system temp folder. No reading names a
 * process or a command line.
 *
 * @module services/core/load-gate/memory-room
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

/**
 * The most heavy jobs that run at once by this rule; a larger slot setting still wins.
 *
 * @internal Exported for testing.
 */
export const ROOMY_MAX_RUNNING = 3;
/**
 * Free memory, in percent, at or above which one more job may start.
 *
 * @internal Exported for testing.
 */
export const ROOMY_FREE_MIN_PERCENT = 40;
/**
 * Free disk, in GB, at or above which one more job may start, unless the caller passes its own.
 *
 * @internal Exported for testing.
 */
export const ROOMY_DISK_MIN_GB = 50;
/**
 * How long the newest running job has run before memory is read for the next one.
 *
 * @internal Exported for testing.
 */
export const ROOMY_SETTLE_MS = 60_000;
/** The pressure level macOS reports when memory is not under pressure. */
const NORMAL_PRESSURE = 1;

/** How much memory and disk this machine has to spare right now. */
export interface MemoryReading {
  /** Free memory, as a percentage of all of it. */
  freePercent: number;
  /** macOS's memory pressure level (1 normal, 2 warn, 4 critical), or `null` elsewhere. */
  pressureLevel: number | null;
  /** Free disk in GB, or `null` when it cannot be read. */
  diskFreeGb: number | null;
}

/** How long one reading command may take before it counts as unanswered. */
const READ_TIMEOUT_MS = 2_000;
/** A fixed path and the C locale, so the printed words are the ones parsed here. */
const READ_ENV = { PATH: '/bin:/usr/bin:/usr/sbin:/sbin', LC_ALL: 'C' };
const BYTES_PER_GB = 1024 ** 3;

/**
 * The free percentage `memory_pressure -Q` prints.
 *
 * @param printed - What it printed.
 * @returns The percentage, or `null` when the line is not there.
 * @internal Exported for testing.
 */
export function parseMemoryPressure(printed: string): number | null {
  const match = /free percentage:\s*(\d+(?:\.\d+)?)%/.exec(printed);
  return match ? Number(match[1]) : null;
}

/**
 * The level `sysctl -n kern.memorystatus_vm_pressure_level` prints.
 *
 * @param printed - What it printed.
 * @returns The level, or `null` when it is not a number.
 * @internal Exported for testing.
 */
export function parsePressureLevel(printed: string): number | null {
  const match = /^\s*(\d+)\s*$/.exec(printed);
  return match ? Number(match[1]) : null;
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

/** Free disk on the volume holding `folder`, in GB, or `null` when it cannot be read. */
function diskFreeGb(folder: string): number | null {
  try {
    const stats = fs.statfsSync(folder);
    return (stats.bavail * stats.bsize) / BYTES_PER_GB;
  } catch {
    return null;
  }
}

/**
 * This machine's memory and disk now: macOS's own readers there, Node's figures elsewhere.
 *
 * @returns The reading, or `null` when memory cannot be read.
 */
export function readSystemMemory(): MemoryReading | null {
  const disk = diskFreeGb(os.tmpdir());
  if (process.platform !== 'darwin') {
    const total = os.totalmem();
    if (total <= 0) return null;
    return { freePercent: (os.freemem() / total) * 100, pressureLevel: null, diskFreeGb: disk };
  }
  const pressure = run('memory_pressure', ['-Q']);
  const free = pressure === null ? null : parseMemoryPressure(pressure);
  const level = run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']);
  const pressureLevel = level === null ? null : parsePressureLevel(level);
  // macOS without its readers: no room, rather than Node's always-low free pages.
  if (free === null || pressureLevel === null) return null;
  return { freePercent: free, pressureLevel, diskFreeGb: disk };
}

/**
 * Whether one more heavy job may start beside the ones running. Memory is read
 * only when nothing cheaper has already said no.
 *
 * @param readMemory - Reads the machine's memory and disk now.
 * @param runningSince - When each running job took its slot, in ms since the epoch.
 * @param now - The time now, in ms since the epoch.
 * @param diskMinGb - The free disk needed, in GB; the repo's runs pass `ci/config.yaml`'s.
 */
export function roomForAnother(
  readMemory: () => MemoryReading | null,
  runningSince: readonly number[],
  now: number,
  diskMinGb: number = ROOMY_DISK_MIN_GB
): boolean {
  if (runningSince.length >= ROOMY_MAX_RUNNING) return false;
  if (runningSince.some((since) => now - since < ROOMY_SETTLE_MS)) return false;
  const reading = readMemory();
  if (reading === null || reading.freePercent < ROOMY_FREE_MIN_PERCENT) return false;
  if (reading.pressureLevel !== null && reading.pressureLevel !== NORMAL_PRESSURE) return false;
  return reading.diskFreeGb !== null && reading.diskFreeGb >= diskMinGb;
}
