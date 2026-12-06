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
import {
  endTaskRun,
  NO_ACCOUNT_ROOM_LINE,
  TaskRunSkippedError,
} from '../../tasks/execution/task-run-endings.js';
import { failedRunTerminal } from '../../tasks/session/finalize-run-terminal.js';
import { createRefusedAskLog } from '@dorkos/shared/run-refusals';
import { portTaskTurns, type TaskTurns } from '../../tasks/execution/task-turns.js';
import { getRunRecord, installRunRecord, turnPort, uninstallRunRecord } from '../index.js';
import { wakeAccountWaits } from '../account-wake.js';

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
  return {
    id,
    label: id,
    main: false,
    room: 'ok',
    usableAgainAt: null,
    liveRuns: 0,
    subscription: true,
    ...extra,
  };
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
  stopBackgroundWork: async () => 'unsupported',
  holdsBackgroundWork: async () => false,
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
function fire(opts: { pinned?: boolean; taskId?: string } = {}): TaskRun {
  const taskId =
    opts.taskId ??
    tasks.createTask({
      name: `post-digest-${crypto.randomUUID().slice(0, 8)}`,
      description: 'test',
      prompt: 'Write the digest.',
      filePath: `/tmp/tasks/${crypto.randomUUID()}/SKILL.md`,
    }).id;
  const run = tasks.createRun(taskId, 'scheduled');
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

/**
 * How the scheduler reads a fire's turn: until it ends, or the error it ends
 * with. Marked handled at once, since each test asserts the ending only after
 * the run has moved, and a rejection with no handler yet is reported as an
 * unhandled error.
 */
function readToEnd(stream: AsyncIterable<unknown>): Promise<void> {
  const read = (async () => {
    for await (const _event of stream) {
      // The scheduler reads the turn until it ends.
    }
  })();
  read.catch(() => {});
  return read;
}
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
      // The account it would use, so the app can say who waits on it (DOR-3115).
      endingDetail: { waitsOn: 'meadow' },
    });
    expect(
      getRunRecord()!
        .store.accountWaits()
        .map((waiting) => waiting.id)
    ).toEqual([turnRun.id]);
    const start = getRunRecord()!
      .effects.listForRun(turnRun.id)
      .find((effect) => effect.kind === 'start_turn')!;
    expect(start.availableAt).toBe(Date.parse(RESET));
  });

  it('looks again at once when the account it waits on is signed in again (DOR-3115)', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [],
    };
    fire();
    await pass();
    expect(handed).toEqual([]);

    facts = { ledger: true, chatOpen: false, current: account('meadow'), others: [] };
    expect(wakeAccountWaits()).toBe(true);
    await pass();
    // Handed over on its own account now, not at its reset the next morning.
    expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
  });

  it('ends a pinned task’s run with the line that names the account and the pin', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { label: 'Meadow', room: 'signed-out' }),
      others: [account('orchard')],
    };
    const run = fire({ pinned: true });
    const read = readToEnd(events);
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

describe('a preview is never the decision', () => {
  it('a run the preview said would stay still waits when admission meets no account with room', async () => {
    facts = { ledger: true, chatOpen: false, current: account('meadow'), others: [] };
    const probe = {
      sessionId: 'chat-preview',
      runtime: 'claude-code',
      cwd: '/demo',
      pinned: false,
    };
    expect(await turnPort()!.previewAccount(probe)).toEqual({ kind: 'stay' });

    // The account ran out between the preview and the start.
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [],
    };
    const run = fire();
    await pass();

    expect(handed).toEqual([]);
    expect(turnRunOf(run)).toMatchObject({ status: 'queued', waitReason: 'account_out' });
  });

  it('a run the preview said would move still runs where it is when admission finds room there', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('orchard')],
    };
    const probe = {
      sessionId: 'chat-preview',
      runtime: 'claude-code',
      cwd: '/demo',
      pinned: false,
    };
    expect(await turnPort()!.previewAccount(probe)).toMatchObject({ kind: 'move' });

    // The account reset between the preview and the start.
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow'),
      others: [account('orchard')],
    };
    const run = fire();
    await pass();

    expect(handed.map((request) => request.accountRef)).toEqual(['meadow']);
    expect(tasks.getRun(run.id)!.accountMove).toBeUndefined();
  });
});

describe('a scheduled run’s account wait is bounded', () => {
  const allOut = (usableAgainAt: string | null): TurnAccountFacts => ({
    ledger: true,
    chatOpen: false,
    current: account('meadow', { room: 'out', usableAgainAt }),
    others: [],
  });

  it('ends an earlier fire still waiting when its task fires again: skipped, and the new fire waits', async () => {
    facts = allOut(RESET);
    const first = fire();
    const firstRead = readToEnd(events);
    await pass();
    expect(turnRunOf(first).waitReason).toBe('account_out');

    const second = fire({ taskId: first.scheduleId });
    await pass();

    expect(turnRunOf(first)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'account_out_superseded' },
    });
    await expect(firstRead).rejects.toBeInstanceOf(TaskRunSkippedError);
    expect(turnRunOf(second).waitReason).toBe('account_out');
  });

  it('waits no longer than just past the reset it waits for, then ends skipped', async () => {
    facts = allOut(RESET);
    const run = fire();
    const read = readToEnd(events);
    await pass();
    expect(turnRunOf(run).notAfter).toBeGreaterThan(Date.parse(RESET));

    // The reset came and went, and still no account has room.
    facts = allOut(null);
    clock = Date.parse(RESET) + 60 * 60_000;
    await pass();

    expect(turnRunOf(run).endingDetail.cancelledBecause).toBe('account_out_expired');
    await expect(read).rejects.toThrow(NO_ACCOUNT_ROOM_LINE);
  });

  it('waits at most a day when no reset is known, as a task that fires once would', async () => {
    facts = allOut(null);
    const run = fire();
    await pass();
    expect(turnRunOf(run).notAfter).toBe(clock + 24 * 60 * 60_000);
  });

  it('shows the skipped line in the task’s run history, on either path', async () => {
    facts = allOut(RESET);
    const run = fire();
    await pass();
    clock = Date.parse(RESET) + 60 * 60_000;
    facts = allOut(null);
    await pass();

    // The scheduler that read the turn writes the row from the error it got.
    const direct = failedRunTerminal({
      sessionId: 'chat-digest',
      startTime: clock,
      error: new TaskRunSkippedError(NO_ACCOUNT_ROOM_LINE),
      outputSummary: '',
      refusals: createRefusedAskLog(),
    });
    expect(direct).toMatchObject({ status: 'skipped', error: NO_ACCOUNT_ROOM_LINE });

    // With no reader left (a restart), the record ends the task's run itself.
    endTaskRun(tasks, run.id, turnRunOf(run), true);
    const [history] = tasks.listRuns({ taskId: run.scheduleId });
    expect(history).toMatchObject({ id: run.id, status: 'skipped', error: NO_ACCOUNT_ROOM_LINE });
  });
});

describe('the account outlook a caller asks before it starts', () => {
  const probe = { sessionId: 'chat-beat', runtime: 'claude-code', cwd: '/demo/agents/juno' };

  it('keeps a chat that runs on an account, unless the caller would open a fresh one', async () => {
    facts = {
      ledger: true,
      chatOpen: true,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('orchard')],
    };
    const port = turnPort()!;
    expect(await port.previewAccount({ ...probe, pinned: false })).toEqual({ kind: 'stay' });
    expect(await port.previewAccount({ ...probe, pinned: false, freshChat: true })).toEqual({
      kind: 'move',
      to: { id: 'orchard', label: 'orchard' },
      why: 'out',
    });
    // A caller that carries the chat's work on elsewhere (a room seat) moves it too.
    expect(await port.previewAccount({ ...probe, pinned: false, carriesOn: true })).toEqual({
      kind: 'move',
      to: { id: 'orchard', label: 'orchard' },
      why: 'out',
    });
  });

  it('carries an open chat on only when its account is out, never when it is only nearly out', async () => {
    const port = turnPort()!;
    const open = (room: AccountFact['room']): TurnAccountFacts => ({
      ledger: true,
      chatOpen: true,
      current: account('meadow', { room }),
      others: [account('orchard')],
    });
    facts = open('nearly-out');
    expect(await port.previewAccount({ ...probe, pinned: false, carriesOn: true })).toEqual({
      kind: 'stay',
    });
    facts = open('signed-out');
    expect(await port.previewAccount({ ...probe, pinned: false, carriesOn: true })).toEqual({
      kind: 'move',
      to: { id: 'orchard', label: 'orchard' },
      why: 'signed-out',
    });
    // A limit its last turn ran into counts as out, whatever the usage says.
    facts = open('ok');
    expect(
      await port.previewAccount({ ...probe, pinned: false, carriesOn: true, afterLimit: true })
    ).toMatchObject({ kind: 'move', why: 'out' });
  });

  it('says when only the main sign-in had room, and when the soonest account is back', async () => {
    facts = {
      ledger: true,
      chatOpen: false,
      current: account('meadow', { room: 'out', usableAgainAt: RESET }),
      others: [account('home', { main: true })],
    };
    expect(await turnPort()!.previewAccount({ ...probe, pinned: false })).toEqual({
      kind: 'none',
      until: RESET,
      onlyMainHadRoom: true,
    });
  });
});
