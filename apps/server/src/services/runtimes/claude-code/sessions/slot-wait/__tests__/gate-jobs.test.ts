/**
 * Which chat a job in the load gate belongs to, read from a real queue folder and
 * a process table the test writes.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TicketQueue } from '../../../../../core/load-gate/ticket-queue.js';
import type { AgentSession } from '../../../agent-types.js';
import { noteGatedShell } from '../gated-shells.js';
import { holdChatProcess } from '../../processes/chat-processes.js';
import { createGateJobs } from '../gate-jobs.js';

const ANA_CLI = 9_000_100;
const BO_CLI = 9_000_200;
/** `claude` → shell → `pnpm heavy`, as the real table shows it. */
const ANA_SHELL = 9_000_101;
const ANA_HEAVY = 9_000_102;
const JOINED = 1_700_000_000_000;
const LIMITS = { slots: 1, load: 0, maxLoad: 16 };

let dir: string;
let ana: AgentSession;
let bo: AgentSession;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-gate-jobs-'));
  ana = {} as AgentSession;
  bo = {} as AgentSession;
  holdChatProcess(ana, ANA_CLI);
  holdChatProcess(bo, BO_CLI);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The line as one process sees it. Every pid counts as alive. */
function lineAs(pid: number): TicketQueue {
  return new TicketQueue({
    dir,
    now: () => JOINED,
    self: { pid, startedAt: 1 },
    probe: { isAlive: () => true, startedAt: () => 1 },
  });
}

/** The reader under test, over the same folder. */
function reader(table: ReadonlyMap<number, number> | null) {
  const processTable = vi.fn(() => table);
  const read = createGateJobs({
    lineJobs: () => lineAs(process.pid).jobs(),
    probe: { processTable },
    now: () => JOINED,
  });
  return { read, processTable };
}

const TABLE = new Map([
  [ANA_CLI, process.pid],
  [BO_CLI, process.pid],
  [ANA_SHELL, ANA_CLI],
  [ANA_HEAVY, ANA_SHELL],
]);

describe('a chat’s job in the load gate', () => {
  it('is a `pnpm heavy` run under its program, waiting and then running', () => {
    const line = lineAs(ANA_HEAVY);
    const ticket = line.enqueue({ job: 'pnpm' });
    expect(reader(TABLE).read(ana, [])).toBe(JOINED);
    expect(reader(TABLE).read(bo, [])).toBeUndefined();

    expect(line.tryAcquire(ticket, LIMITS)).toBe('slot');
    expect(reader(TABLE).read(ana, [])).toBe(0);

    line.release(ticket);
    expect(reader(TABLE).read(ana, [])).toBeUndefined();
  });

  it('is never this server’s own ticket, which would claim every chat', () => {
    lineAs(process.pid).enqueue({ job: 'pnpm' });
    const { read, processTable } = reader(TABLE);
    expect(read(ana, [])).toBeUndefined();
    expect(processTable).not.toHaveBeenCalled();
  });

  it('is a background shell that waited its turn, while that shell lives', () => {
    noteGatedShell(ana, { stdout: '', backgroundTaskId: 'shell-1' });
    const { read } = reader(TABLE);
    expect(read(ana, ['shell-1'])).toBe(0);
    expect(read(ana, ['dev-server'])).toBeUndefined();
    expect(read(bo, ['shell-1'])).toBeUndefined();
  });

  it('is assumed when the process table cannot be read', () => {
    lineAs(ANA_HEAVY).enqueue({ job: 'pnpm' });
    expect(reader(null).read(bo, [])).toBe(0);
  });
});
