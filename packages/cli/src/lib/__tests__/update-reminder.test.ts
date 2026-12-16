/**
 * The reminder keeps printing while the main thread is stuck (the backup and
 * the step 3 reads hold it for a minute or more), and nothing from it lands
 * after it is stopped. Real worker, real file descriptor, a short interval.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startUpdateReminder } from '../update-reminder.js';

// Long enough that a loaded runner's slow worker start still lands the first tick inside the block.
const INTERVAL_MS = 2_000;

/** Hold the main thread, the way a long synchronous step does: no timers, no I/O callbacks. */
function blockMainThread(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

let dir: string;
let file: string;
let fd: number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-reminder-'));
  file = path.join(dir, 'out.txt');
  fd = fs.openSync(file, 'w');
});

afterEach(() => {
  fs.closeSync(fd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const written = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);

// The blocks add up to 2.5 intervals, past vitest's default 5 s.
describe('startUpdateReminder', { timeout: 15_000 }, () => {
  it('reminds while the main thread is blocked, and never after it is stopped', () => {
    const stop = startUpdateReminder({ fd, startedAt: Date.now(), intervalMs: INTERVAL_MS });

    blockMainThread(INTERVAL_MS * 1.5);
    expect(written()).toEqual(['  Still updating · 2 s']);

    stop();
    fs.writeSync(fd, 'Data updated in 3 s.\n');
    // Past the next reminder's time: a worker that missed the stop would print it now.
    blockMainThread(INTERVAL_MS);
    expect(written()).toEqual(['  Still updating · 2 s', 'Data updated in 3 s.']);
  });

  it('prints nothing when stopped before a reminder is due', () => {
    const stop = startUpdateReminder({ fd, startedAt: Date.now(), intervalMs: INTERVAL_MS });
    blockMainThread(INTERVAL_MS / 4);
    stop();
    stop();

    blockMainThread(INTERVAL_MS * 1.2);
    expect(written()).toEqual([]);
  });
});
