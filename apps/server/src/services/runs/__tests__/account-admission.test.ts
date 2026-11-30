/**
 * Admission's account step (DOR-5190) for a scheduled run, through the real
 * run record, outbox, `start_turn` handler and the scheduler's door: the
 * computer face is a double that answers the account facts and records what
 * it was handed.
 *
 * A run whose account is out starts on another account with room, and its
 * task's run row says which and why; with no account to take it, it waits
 * (`account_out`) until the soonest is usable again; a task pinned to its
 * account ends with the line that says so. The account a run goes on is
 * written once and read back from the record, so a hand-over tried again (or
 * after a restart) goes on the same one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type {
  AccountFact,
  TurnAccountFacts,
  TurnAccountFactsQuestion,
} from '@dorkos/shared/turn-account';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { TaskRun } from '@dorkos/shared/types';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { TaskStore } from '../../tasks/task-store.js';
import { portTaskTurns, type TaskTurns } from '../../tasks/execution/task-turns.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';

const EPOCH = '01BOOTEPOCHACCOUNT00000000';
const RESET = '2026-12-01T09:00:00.000Z';

let db: Db;
let clock: number;
let tasks: TaskStore;
let turns: TaskTurns;
let facts: TurnAccountFacts;
let asked: TurnAccountFactsQuestion[];
let handed: TurnStartRequest[];
let failNextStart: boolean;

function account(id: string, extra: Partial<AccountFact> = {}): AccountFact {
  return { id, label: id, main: false, room: 'ok', usableAgainAt: null, liveRuns: 0, ...extra };
}

/** The computer face: it answers the facts it is given, and takes every run. */
const face: ComputerTurnPort = {
  async start(request) {
    if (failNextStart) {
      failNextStart = false;
      throw new Error('the launch path is not ready');
    }
    handed.push(request);
    return { accepted: true };
  },
  withdraw: () => true,
  holds: () => false,
  removeQueued: () => false,
  stop: async () => undefined,
  async accountFacts(question) {
    asked.push(question);
    return facts;
  },
};

/** Boot the record and the scheduler's door, as startup orders them. */
function boot(): void {
  installRunRecord(db, { epoch: EPOCH, now: () => clock, computer: () => face });
  turns = portTaskTurns(turnPort, tasks);
}

/** What the scheduler reads of the last fire's turn. */
let events: AsyncIterable<unknown>;

/** A scheduled fire of a task, its turn started through the door. */
function fire(opts: { pinned?: boolean } = {}): TaskRun {
  const task = tasks.createTask({
    name: `post-digest-${crypto.randomUUID().slice(0, 8)}`,
    description: 'test',
    prompt: 'Write the digest.',
    filePath: `/tmp/tasks/${crypto.randomUUID()}/SKILL.md`,
  });
  const run = tasks.createRun(task.id, 'scheduled');
  ({ events } = turns.open({
    runId: run.id,
    sessionId: crypto.randomUUID(),
    cwd: '/demo/agents/scribe',
    prompt: 'Write the digest.',
    runtime: 'claude-code',
    permissionMode: 'acceptEdits',
    settings: { accountHint: 'meadow', ...(opts.pinned ? { accountPinned: true } : {}) },
    systemPromptAppend: '',
    attended: false,
    hasStarted: false,
  }));
  return run;
}

/** The turn run a task's run started. */
function turnRunOf(run: TaskRun) {
  return getRunRecord()!.store.findBySource(`task-run:${run.id}`)!;
}

/** One worker pass, and everything it set going. */
async function pass(): Promise<void> {
  await getRunRecord()!.worker.runOnce();
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  db = createTestDb();
  clock = Date.parse('2026-11-30T12:00:00.000Z');
  tasks = new TaskStore(db);
  asked = [];
  handed = [];
  failNextStart = false;
  facts = { ledger: false };
  boot();
});

afterEach(() => {
  uninstallRunRecord();
});

describe('a scheduled run’s account', () => {
  it('starts on another account when its own is out, and its run row says which and why', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('orchard')],
    };
    const run = fire();
    await pass();

    expect(asked[0]).toMatchObject({ runtime: 'claude-code', accountHint: 'meadow' });
    expect(handed.map((request) => request.accountRef)).toEqual(['orchard']);
    expect(turnRunOf(run).accountRef).toBe('orchard');
    expect(tasks.getRun(run.id)!.accountMove).toEqual({
      from: { id: 'meadow', label: 'meadow' },
      to: { id: 'orchard', label: 'orchard' },
      reason: 'limited',
    });
  });

  it('runs where it was going when nothing is known about its accounts', async () => {
    const run = fire();
    await pass();

    expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
    expect(tasks.getRun(run.id)!.accountMove).toBeUndefined();
  });

  it('waits until the soonest account is usable again when none has room', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('home', { main: true })],
    };
    const run = fire();
    await pass();

    const turnRun = turnRunOf(run);
    expect(handed).toEqual([]);
    expect(turnRun).toMatchObject({
      status: 'queued',
      waitReason: 'account_out',
      accountRef: null,
    });
    const start = getRunRecord()!
      .effects.listForRun(turnRun.id)
      .find((effect) => effect.kind === 'start_turn')!;
    expect(start.availableAt).toBe(Date.parse(RESET));
  });

  it('ends a pinned task’s run with the line that names the account and the pin', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { label: 'Meadow', room: 'signed-out' }),
      others: [account('orchard')],
    };
    const run = fire({ pinned: true });
    const read = (async () => {
      for await (const _event of events) {
        // The scheduler reads the turn until it ends.
      }
    })();
    await pass();

    expect(handed).toEqual([]);
    expect(turnRunOf(run).status).toBe('cancelled');
    await expect(read).rejects.toThrow('Meadow is signed out. This task runs only on Meadow.');
  });

  it('goes on the account it was let go on when its hand-over is tried again, without asking again', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('orchard')],
    };
    failNextStart = true;
    const run = fire();
    await pass();
    expect(turnRunOf(run).accountRef).toBe('orchard');
    expect(handed).toEqual([]);

    // The account is read from the record now, as after a restart: never asked again.
    facts = { ledger: true, chatOpen: false, current: account('meadow'), others: [] };
    clock += 10 * 60_000;
    await pass();

    expect(asked).toHaveLength(1);
    expect(handed.map((request) => request.accountRef)).toEqual(['orchard']);
    expect(tasks.getRun(run.id)!.accountMove).toMatchObject({ to: { id: 'orchard' } });
  });
});
