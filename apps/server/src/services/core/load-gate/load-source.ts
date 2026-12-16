/**
 * Where the load gate reads how busy the machine is (DOR-4209), and how much
 * memory it has to spare (`memory-room.ts`).
 *
 * @module services/core/load-gate/load-source
 */
import os from 'node:os';
import { readSystemMemory, type MemoryReading } from './memory-room.js';

/** Something that answers how busy this machine is right now. */
export interface LoadSource {
  /** The five-minute load average, as `uptime` prints it. */
  fiveMinute(): number;
  /** Free memory and swap in use now, or `null` when they cannot be read. */
  memory(): MemoryReading | null;
}

/** Where `os.loadavg()` keeps the five-minute figure. */
const FIVE_MINUTE_INDEX = 1;
/**
 * How long one memory reading is reused: just under the gate's 5-second poll, so
 * every waiting job in one poll shares one pair of reads.
 */
const MEMORY_CACHE_MS = 4_000;

let kept: { at: number; reading: MemoryReading | null } | undefined;

/**
 * The machine's own load average and memory. On Windows, where Node reports a
 * zero load, the gate never sees the machine as busy and only the slot count
 * and memory hold jobs back.
 */
export const systemLoadSource: LoadSource = {
  fiveMinute: () => os.loadavg()[FIVE_MINUTE_INDEX] ?? 0,
  memory: () => {
    const at = Date.now();
    if (kept === undefined || at - kept.at >= MEMORY_CACHE_MS) {
      kept = { at, reading: readSystemMemory() };
    }
    return kept.reading;
  },
};

/**
 * A load source a test sets by hand.
 *
 * @internal Exported for testing.
 */
export interface FixedLoadSource extends LoadSource {
  /**
   * Change the load every later reading returns.
   *
   * @param load - The new five-minute load average.
   */
  set(load: number): void;
  /**
   * Change the memory every later reading returns.
   *
   * @param reading - The new reading, or `null` for one that cannot be had.
   */
  setMemory(reading: MemoryReading | null): void;
}

/**
 * A load source that returns whatever it was last set to, for tests. Its memory
 * cannot be read until a test sets it, so it never makes room for another job
 * by itself.
 *
 * @param initial - The load it reports until {@link FixedLoadSource.set} changes it.
 * @internal Exported for testing.
 */
export function fixedLoadSource(initial: number): FixedLoadSource {
  let load = initial;
  let memory: MemoryReading | null = null;
  return {
    fiveMinute: () => load,
    memory: () => memory,
    set: (next) => {
      load = next;
    },
    setMemory: (next) => {
      memory = next;
    },
  };
}
