/**
 * Room for one more heavy job when memory allows: the readings, the rule, and
 * the shared queue starting a job past its slot count by it. The queue runs over
 * a real temp folder; the memory reading is a value the test hands in.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixedLoadSource } from '../load-source.js';
import {
  ROOMY_MAX_RUNNING,
  ROOMY_SETTLE_MS,
  parseMemoryPressure,
  parseSwapUsed,
  roomForAnother,
  type MemoryReading,
} from '../memory-room.js';
import { TicketQueue } from '../ticket-queue.js';

const NOW = Date.UTC(2026, 11, 9, 12);
const ROOMY: MemoryReading = { freePercent: 57, swapUsedMb: 2_048 };
const SETTLED = NOW - ROOMY_SETTLE_MS;

describe('readings', () => {
  it('reads the free percentage memory_pressure -Q prints', () => {
    const printed =
      'The system has 51539607552 (3145728 pages with a page size of 16384).\n' +
      'System-wide memory free percentage: 57%\n';
    expect(parseMemoryPressure(printed)).toBe(57);
    expect(parseMemoryPressure('no such line')).toBeNull();
  });

  it('reads the swap in use sysctl vm.swapusage prints, in MB', () => {
    expect(parseSwapUsed('total = 17408.00M  used = 15761.25M  free = 1646.75M  (encrypted)')).toBe(
      15_761.25
    );
    expect(parseSwapUsed('total = 4.00G  used = 1.50G  free = 2.50G')).toBe(1_536);
    expect(parseSwapUsed('total = 0.00M  used = 0.00M  free = 0.00M')).toBe(0);
    expect(parseSwapUsed('garbage')).toBeNull();
  });
});

describe('roomForAnother', () => {
  const read = (reading: MemoryReading | null) => () => reading;

  it('lets one more start while memory is free, swap is low and the last start has settled', () => {
    expect(roomForAnother(read(ROOMY), [SETTLED], NOW)).toBe(true);
    expect(roomForAnother(read({ freePercent: 40, swapUsedMb: null }), [SETTLED], NOW)).toBe(true);
  });

  it('waits when free memory is under 40% or swap in use is 12 GB or more', () => {
    expect(roomForAnother(read({ freePercent: 39, swapUsedMb: 0 }), [SETTLED], NOW)).toBe(false);
    expect(roomForAnother(read({ freePercent: 90, swapUsedMb: 12_288 }), [SETTLED], NOW)).toBe(
      false
    );
  });

  it('waits when memory cannot be read', () => {
    expect(roomForAnother(read(null), [SETTLED], NOW)).toBe(false);
  });

  it('never reads memory while the newest job is still starting up, or at the cap', () => {
    let reads = 0;
    const counted = () => {
      reads += 1;
      return ROOMY;
    };
    expect(roomForAnother(counted, [SETTLED, NOW - 1_000], NOW)).toBe(false);
    const atCap = Array.from({ length: ROOMY_MAX_RUNNING }, () => SETTLED);
    expect(roomForAnother(counted, atCap, NOW)).toBe(false);
    expect(reads).toBe(0);
  });
});

describe('a fixed load source', () => {
  it('reports no memory reading until a test sets one', () => {
    const source = fixedLoadSource(1);
    expect(source.memory()).toBeNull();
    source.setMemory(ROOMY);
    expect(source.memory()).toEqual(ROOMY);
  });
});

describe('the queue starts one more job when there is room', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-memory-room-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('starts the first in line past the slot count, one at a time, never the second', () => {
    const queue = new TicketQueue({ dir });
    const [a, b, c] = [1, 2, 3].map(() => queue.enqueue({ job: 'pnpm' })) as [
      ReturnType<TicketQueue['enqueue']>,
      ReturnType<TicketQueue['enqueue']>,
      ReturnType<TicketQueue['enqueue']>,
    ];
    const seen: number[][] = [];
    const limits = (room: boolean) => ({
      slots: 1,
      load: 2,
      maxLoad: 16,
      roomForMore: (since: readonly number[]) => {
        seen.push([...since]);
        return room;
      },
    });
    expect(queue.tryAcquire(a, limits(true))).toBe('slot');
    // c is not first in line, so the room is b's alone, and c never asks (a memory read).
    expect(queue.tryAcquire(c, limits(true))).toBe('wait');
    // A free slot needs no room either: the rule is asked only once every slot is taken.
    expect(seen).toEqual([]);
    expect(queue.tryAcquire(b, limits(false))).toBe('wait');
    expect(queue.tryAcquire(b, limits(true))).toBe('slot');
    expect(queue.runningCount()).toBe(2);
    expect(seen.at(-1)).toHaveLength(1);
    // Without the rule, the slot count holds as before.
    expect(queue.tryAcquire(c, { slots: 1, load: 2, maxLoad: 16 })).toBe('wait');
    expect(queue.tryAcquire(c, limits(true))).toBe('slot');
    expect(
      fs
        .readdirSync(dir)
        .filter((name) => name.startsWith('slot-'))
        .sort()
    ).toEqual(['slot-0.json', 'slot-1.json', 'slot-2.json']);
  });

  it('starts nothing past the slot count while the load is at the limit', () => {
    const queue = new TicketQueue({ dir });
    const a = queue.enqueue({ job: 'pnpm' });
    const b = queue.enqueue({ job: 'pnpm' });
    expect(queue.tryAcquire(a, { slots: 1, load: 2, maxLoad: 16 })).toBe('slot');
    const busy = { slots: 1, load: 16, maxLoad: 16, roomForMore: () => true };
    expect(queue.tryAcquire(b, busy)).toBe('wait');
  });
});
