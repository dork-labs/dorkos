/**
 * Room for one more heavy job when memory allows: the readings, the rule, and
 * the shared queue starting a job past its slot count by it. The queue runs over
 * a real temp folder; the memory reading is a value the test hands in.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixedLoadSource } from '../load-source.js';
import {
  ROOMY_DISK_MIN_GB,
  ROOMY_FREE_MIN_PERCENT,
  ROOMY_MAX_RUNNING,
  ROOMY_SETTLE_MS,
  parseMemoryPressure,
  parsePressureLevel,
  roomForAnother,
  type MemoryReading,
} from '../memory-room.js';
import { TicketQueue } from '../ticket-queue.js';

const NOW = Date.UTC(2026, 11, 9, 12);
const ROOMY: MemoryReading = { freePercent: 57, pressureLevel: 1, diskFreeGb: 200 };
const SETTLED = NOW - ROOMY_SETTLE_MS;

describe('readings', () => {
  it('reads the free percentage memory_pressure -Q prints', () => {
    const printed =
      'The system has 51539607552 (3145728 pages with a page size of 16384).\n' +
      'System-wide memory free percentage: 57%\n';
    expect(parseMemoryPressure(printed)).toBe(57);
    expect(parseMemoryPressure('no such line')).toBeNull();
  });

  it('reads the pressure level sysctl kern.memorystatus_vm_pressure_level prints', () => {
    expect(parsePressureLevel('1\n')).toBe(1);
    expect(parsePressureLevel('4')).toBe(4);
    expect(parsePressureLevel('normal')).toBeNull();
  });
});

describe('roomForAnother', () => {
  const read = (reading: MemoryReading | null) => () => reading;

  it('lets one more start while memory is free, pressure is normal, disk is free and the last start has settled', () => {
    expect(roomForAnother(read(ROOMY), [SETTLED], NOW)).toBe(true);
    // Off macOS there is no pressure level; free memory decides alone.
    expect(
      roomForAnother(read({ ...ROOMY, freePercent: 40, pressureLevel: null }), [SETTLED], NOW)
    ).toBe(true);
  });

  it('waits when free memory is under 40%, pressure is raised, or disk is under the floor', () => {
    expect(roomForAnother(read({ ...ROOMY, freePercent: 39 }), [SETTLED], NOW)).toBe(false);
    expect(roomForAnother(read({ ...ROOMY, pressureLevel: 2 }), [SETTLED], NOW)).toBe(false);
    expect(roomForAnother(read({ ...ROOMY, diskFreeGb: 49 }), [SETTLED], NOW)).toBe(false);
    expect(roomForAnother(read({ ...ROOMY, diskFreeGb: null }), [SETTLED], NOW)).toBe(false);
  });

  it('takes a disk floor from its caller', () => {
    expect(roomForAnother(read({ ...ROOMY, diskFreeGb: 60 }), [SETTLED], NOW, 80)).toBe(false);
    expect(roomForAnother(read({ ...ROOMY, diskFreeGb: 60 }), [SETTLED], NOW, 20)).toBe(true);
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

  it("keeps the repo order line's numbers (ci/config.yaml local.heavy_second_*)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const config = fs.readFileSync(path.join(here, '../../../../../../../ci/config.yaml'), 'utf8');
    const value = (key: string) => Number(new RegExp(`^\\s+${key}: (\\d+)`, 'm').exec(config)?.[1]);
    expect(ROOMY_FREE_MIN_PERCENT).toBe(value('heavy_second_free_min_pct'));
    expect(ROOMY_DISK_MIN_GB).toBe(value('heavy_second_disk_min_gb'));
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
