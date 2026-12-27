/**
 * What another computer reports, written once as that computer's (spec
 * `space-computer-contract` §5.7, proofs D3 and D4; step W14), on the real
 * run record and the real record writers. Only the services the writers hand
 * on to are fakes, registered through their ports.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { RunStatus } from '@dorkos/shared/turn-port';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../records/index.js';
import { mintComputerRecordFrom } from '../../records/from.js';
import { remoteRunOwner } from '../remote-owner.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import {
  installRunMarkKeeper,
  MarkNotKeptError,
  runCarriesOutsiderMark,
} from '../../turn-levels/run-marks.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteFactsOver } from '../../remote-runs/__tests__/remote-fact-fakes.js';
import {
  createWireReceiver,
  outcomeJsonOf,
  WIRE_OUTCOME_MAX_BYTES,
  type WireReceiver,
  type WireReport,
} from '../wire-receiver.js';

/** How far ahead of the home's clock a report's id may be (`wire-receiver.ts`, file-local). */
const WIRE_REPORT_SKEW_MS = 5 * 60 * 1_000;

const EPOCH = '01BOOTEPOCH000000000000000';
const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const OTHER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1_000;

let db: Db;
let store: RunStore;
let receiver: WireReceiver;
let toolCall: ReturnType<typeof vi.fn<NonNullable<RecordPorts['toolCall']>>>;
let emit: ReturnType<typeof vi.fn<NonNullable<RecordPorts['activity']>['emit']>>;
let counter = 0;
const chat = () => `chat-wire-${(counter += 1)}`;

/** A run of `chatId` on Codex, put straight into `status`, owned by `owner`. */
function runOf(chatId: string, status: RunStatus, owner = remoteRunOwner(HOST, BOOT)): TurnRun {
  const run = store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime: 'codex', ownerEpoch: owner })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

/** A runtime tool call the run's agent made. */
const toolUse = (run: TurnRun): ComputerRecord => ({
  kind: 'tool_use',
  actor: { kind: 'agent', agentId: AGENT },
  at: NOW,
  runId: run.id,
  chatId: run.sessionId,
  entry: {
    via: 'tool_call',
    runtime: 'codex',
    toolCallId: 'call-1',
    name: 'shell',
    input: '{"command":"ls"}',
    outcome: 'ok',
  },
});

const put = (record: unknown, over: Partial<WireReport> = {}): WireReport =>
  ({ op: 'records.put', id: ulid(NOW), bootId: BOOT, record, ...over }) as WireReport;

const fact = (body: unknown, over: Partial<WireReport> = {}): WireReport =>
  ({ op: 'run.fact', id: ulid(NOW), bootId: BOOT, fact: body, ...over }) as WireReport;

const receipts = () => db.select().from(wireReceipts).all();

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => NOW });
  toolCall = vi.fn<NonNullable<RecordPorts['toolCall']>>();
  emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => undefined);
  setRecordPorts({
    toolCall,
    activity: { emit },
    agentOf: (agentId) => (agentId === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
  });
  receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
    now: () => NOW,
  });
});

afterEach(() => resetRecordPorts());

describe('a report sent twice is written once', () => {
  it('one tool-call row for a record delivered twice (D4), named as the computer’s', () => {
    const run = runOf(chat(), 'running');
    const report = put(toolUse(run));
    receiver.receive(report, { hostId: HOST });
    receiver.receive(report, { hostId: HOST });
    expect(toolCall).toHaveBeenCalledTimes(1);
    expect(toolCall.mock.calls[0]![0]).toMatchObject({
      sessionId: run.sessionId,
      agentPath: '/agents/ada',
      reportedBy: { via: 'computer', hostId: HOST },
    });
    expect(receipts()).toEqual([
      expect.objectContaining({
        op: 'records.put',
        state: 'done',
        outcome: 'applied',
        runId: run.id,
      }),
    ]);
  });

  it('one transition for a fact delivered twice, and a replay never flips a later fact (D3)', () => {
    const run = runOf(chat(), 'running');
    const waiting = fact({ kind: 'waiting_on_person', runId: run.id });
    receiver.receive(waiting, { hostId: HOST });
    receiver.receive(fact({ kind: 'resumed_from_person', runId: run.id }), { hostId: HOST });
    receiver.receive(waiting, { hostId: HOST });
    expect(store.get(run.id)!.waitingOnPerson).toBe(false);
    expect(receipts()).toHaveLength(2);
  });

  it('a run ended twice ends once', () => {
    const run = runOf(chat(), 'running');
    const ended = fact({ kind: 'ended', runId: run.id, ending: 'completed' });
    receiver.receive(ended, { hostId: HOST });
    const once = store.get(run.id)!;
    receiver.receive(ended, { hostId: HOST });
    expect(once.status).toBe('ended');
    expect(store.get(run.id)).toEqual(once);
  });
});

describe('a mark whose chat cannot keep it', () => {
  afterEach(() => installRunMarkKeeper(null));

  it('is not answered as taken, on a live run or an ended one, and is written when sent again', () => {
    for (const status of ['running', 'ended'] as const) {
      const run = runOf(chat(), status);
      const actor = { kind: 'agent', agentId: AGENT };
      const raised = { mark: 'outsider' };
      const report = put({ kind: 'mark_raised', actor, at: NOW, runId: run.id, raised });
      const before = receipts().length;
      installRunMarkKeeper(() => {
        throw new MarkNotKeptError();
      });
      expect(() => receiver.receive(report, { hostId: HOST })).toThrow(MarkNotKeptError);
      expect(receipts()).toHaveLength(before);
      expect(runCarriesOutsiderMark(store, run.id)).toBe(false);
      installRunMarkKeeper(null);
      setRecordPorts({ outsider: () => {}, lateMark: () => {} });
      receiver.receive(report, { hostId: HOST });
      expect(receipts()).toHaveLength(before + 1);
      expect(runCarriesOutsiderMark(store, run.id)).toBe(true);
    }
  });
});

describe('a report that does not hold is dropped, answered the same, and counted', () => {
  it.each<[string, () => WireReport]>([
    [
      'a run another computer owns',
      () => put(toolUse(runOf(chat(), 'running', remoteRunOwner(OTHER_HOST, BOOT)))),
    ],
    [
      'a run of an earlier boot claimed by a later one',
      () => put(toolUse(runOf(chat(), 'running')), { bootId: OTHER_BOOT }),
    ],
    ['a run this Mac owns', () => put(toolUse(runOf(chat(), 'running', EPOCH)))],
    [
      // One with no run is kept (R1, `records/runless.ts`); one with no chat names nobody's.
      'a tool use that names no run and no chat',
      () => {
        const run = runOf(chat(), 'running');
        const {
          runId: _runId,
          chatId: _chatId,
          ...record
        } = toolUse(run) as ComputerRecord & { runId?: string; chatId?: string };
        return put(record);
      },
    ],
    [
      'an audit row, whose actor would be whoever is signed in here',
      () => {
        const run = runOf(chat(), 'running');
        return put({
          ...toolUse(run),
          entry: {
            via: 'audit',
            action: 'relay.passkey.removed-stale',
            operation: 'remove',
            target: { type: 'session-relay', id: 'x' },
            outcome: 'ok',
            summary: 'Removed',
          },
        });
      },
    ],
    [
      'a start from a boot that does not own the run',
      () => {
        const run = runOf(chat(), 'starting');
        return fact(
          {
            kind: 'started',
            runId: run.id,
            sessionId: run.sessionId,
            runtime: 'codex',
            runtimeTurnRef: 1,
            openedBy: 'caller',
          },
          { bootId: OTHER_BOOT }
        );
      },
    ],
    [
      'a bound fact',
      () =>
        fact({
          kind: 'bound',
          sessionId: chat(),
          turnBindingId: 'b-1',
          agentId: AGENT,
          openedAt: NOW,
        }),
    ],
    [
      'a join that would supersede a run this Mac queued',
      () => {
        const own = runOf(chat(), 'running');
        const mine = runOf(chat(), 'queued', EPOCH);
        return fact({ kind: 'accepted', runId: own.id, joinedRunId: mine.id });
      },
    ],
    [
      'a fact on a run this Mac owns',
      () => fact({ kind: 'ended', runId: runOf(chat(), 'running', EPOCH).id, ending: 'completed' }),
    ],
    [
      'a fact on a run another computer owns',
      () =>
        fact({
          kind: 'ended',
          runId: runOf(chat(), 'running', remoteRunOwner(OTHER_HOST, BOOT)).id,
          ending: 'completed',
        }),
    ],
    [
      'a chat-level record for a chat whose newest run is this Mac’s',
      () => {
        const chatId = chat();
        runOf(chatId, 'ended');
        runOf(chatId, 'running', EPOCH);
        return put({
          kind: 'beat_noted',
          actor: { kind: 'agent', agentId: AGENT },
          at: NOW,
          chatId,
        });
      },
    ],
  ])('%s', (_case, make) => {
    const report = make();
    receiver.receive(report, { hostId: HOST });
    expect(toolCall).not.toHaveBeenCalled();
    expect(receiver.dropsOf(HOST)).toBe(1);
    expect(receipts().every((row) => row.outcome === 'dropped')).toBe(true);
  });

  it.each([
    ['this Mac', () => EPOCH],
    ['another computer', () => remoteRunOwner(OTHER_HOST, BOOT)],
  ])('a fact never moves a run %s owns', (_case, owner) => {
    const run = runOf(chat(), 'running', owner());
    receiver.receive(fact({ kind: 'ended', runId: run.id, ending: 'completed' }), {
      hostId: HOST,
    });
    expect(store.get(run.id)!.status).toBe('running');
  });

  it('keeps a receipt until its own id is too old to take again', () => {
    const run = runOf(chat(), 'running');
    receiver.receive(put(toolUse(run), { id: ulid(NOW + 4 * 60 * 1_000) }), { hostId: HOST });
    expect(receipts()[0]!.createdAt).toBe(NOW + 4 * 60 * 1_000);
  });

  it('a report older than its receipt is kept (S1) is dropped with no receipt', () => {
    const run = runOf(chat(), 'running');
    receiver.receive(put(toolUse(run), { id: ulid(NOW - 8 * DAY) }), { hostId: HOST });
    expect(toolCall).not.toHaveBeenCalled();
    expect(receipts()).toHaveLength(0);
    expect(receiver.dropsOf(HOST)).toBe(1);
  });

  it('a writer that fails partway leaves only a dropped receipt', () => {
    toolCall.mockImplementation(() => {
      throw new Error('the audit log is full');
    });
    receiver.receive(put(toolUse(runOf(chat(), 'running'))), { hostId: HOST });
    expect(receipts()).toEqual([expect.objectContaining({ outcome: 'dropped' })]);
  });

  it('a tool call’s name and error reach the row with nothing unshown', () => {
    const run = runOf(chat(), 'running');
    const record = toolUse(run) as ComputerRecord & { entry: Record<string, unknown> };
    receiver.receive(
      put({ ...record, entry: { ...record.entry, name: 'sh‮ell', error: 'no\u0007pe' } }),
      { hostId: HOST }
    );
    expect(toolCall).toHaveBeenCalledWith(expect.objectContaining({ name: 'shell' }), 'ok', 'nope');
  });
});

describe('another computer’s Activity line is cleaned before anyone reads it', () => {
  const line = (over: Record<string, unknown>): ComputerRecord =>
    ({
      kind: 'activity',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: NOW,
      by: 'dorkos',
      category: 'system',
      eventType: 'repo_config.running',
      resourceType: 'folder',
      resourceId: '/work/repo',
      summary: 'Repo settings are running.',
      ...over,
    }) as ComputerRecord;

  it('drops unshown characters and a session fact, and names the computer', () => {
    receiver.receive(
      put(
        line({
          resourceId: '/work/‮repo',
          metadata: { kind: 'hooks', sessionId: 'chat-x', 'bad key': 1 },
        })
      ),
      { hostId: HOST }
    );
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: '/work/repo',
        metadata: { kind: 'hooks', reportedBy: { via: 'computer', hostId: HOST } },
      })
    );
  });

  it('writes nothing for an event no computer reports', () => {
    receiver.receive(put(line({ eventType: 'config.changed' })), { hostId: HOST });
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('the kinds only another computer reports, through the receiver', () => {
  it('writes a relay event, and a project config line only on a run it holds', () => {
    const computerRelay = vi.fn(() => true);
    setRecordPorts({
      toolCall,
      activity: { emit },
      agentOf: (agentId) => (agentId === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
      computerRelay,
    });
    const run = runOf(chat(), 'running');
    const relay = {
      kind: 'relay_event',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: NOW,
      action: 'computer_relay.device.new',
      deviceRef: 'device-7',
    };
    const config = {
      kind: 'project_config_seen',
      actor: { kind: 'agent', agentId: AGENT },
      at: NOW,
      runId: run.id,
      activityKind: 'codex_project_config.loaded',
      folder: '/work/cedar',
      fileCount: 1,
      filesDigest: 'c'.repeat(64),
    };
    receiver.receive(put(relay), { hostId: HOST });
    receiver.receive(put(config), { hostId: HOST });
    receiver.receive(put({ ...config, runId: undefined }), { hostId: HOST });
    expect(computerRelay).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(receiver.dropsOf(HOST)).toBe(1);
  });
});

describe('a source is the one the receiver minted', () => {
  it('a copy of a computer’s source is refused', () => {
    const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
    const copy = { ...mintComputerRecordFrom(HOST, BOOT) };
    expect(() => writers.write(toolUse(runOf(chat(), 'running')), copy)).toThrow(
      /built by the server/
    );
  });
});

describe('the sweep', () => {
  const receipt = (
    runId: string,
    op: 'tools.call' | 'records.put',
    state: 'running' | 'done',
    createdAt = NOW
  ) =>
    db
      .insert(wireReceipts)
      .values({
        hostId: HOST,
        bootId: BOOT,
        callId: ulid(NOW),
        op,
        runId,
        state,
        outcome: state === 'done' ? 'answered' : null,
        createdAt,
      })
      .run();
  const settle = (run: TurnRun, msAgo: number) =>
    db
      .update(turnRuns)
      .set({ settledAt: new Date(NOW - msAgo).toISOString() })
      .where(eq(turnRuns.id, run.id))
      .run();

  it('deletes a tool call’s row 10 minutes after its run settled, and keeps one whose run has not', () => {
    const settled = runOf(chat(), 'ended');
    settle(settled, 11 * 60 * 1_000);
    const live = runOf(chat(), 'running');
    receipt(settled.id, 'tools.call', 'done');
    receipt(live.id, 'tools.call', 'done');
    expect(receiver.sweep()).toBe(1);
    expect(receipts().map((row) => row.runId)).toEqual([live.id]);
  });

  it('keeps a report’s row 7 days after its run settles and after it was made, never a running row', () => {
    const run = runOf(chat(), 'ended');
    settle(run, 11 * 60 * 1_000);
    // Past its own 7 days, but not yet past the hard ceiling (7 days and the clock skew).
    receipt(run.id, 'records.put', 'done', NOW - 7 * DAY - 60_000);
    receipt(run.id, 'records.put', 'done', NOW - DAY);
    receipt(run.id, 'tools.call', 'running');
    expect(receiver.sweep()).toBe(0);
    settle(run, 8 * DAY);
    expect(receiver.sweep()).toBe(1);
    expect(receipts().map((row) => row.createdAt)).toEqual([NOW - DAY, NOW]);
  });

  it('keeps an ask a restart left waiting as expired past the hold cap, never deleting it early', () => {
    const ask = (createdAt: number) =>
      db
        .insert(wireReceipts)
        .values({
          hostId: HOST,
          bootId: BOOT,
          callId: ulid(NOW),
          op: 'asks.raise',
          runId: null,
          state: 'running',
          createdAt,
        })
        .run();
    ask(NOW - 12 * 60 * 1_000);
    ask(NOW - 60_000);
    expect(receiver.sweep()).toBe(0);
    expect(receipts().map((row) => [row.state, row.outcomeJson])).toEqual([
      ['done', '{"outcome":"expired"}'],
      ['running', null],
    ]);
  });

  it('deletes any row past the hard ceiling, a tool call whose run never settles and a running one included', () => {
    const live = runOf(chat(), 'running');
    const old = NOW - 7 * DAY - WIRE_REPORT_SKEW_MS - 1;
    receipt(live.id, 'tools.call', 'done', old);
    receipt(live.id, 'tools.call', 'running', old);
    receipt(live.id, 'records.put', 'done', old);
    receipt(live.id, 'tools.call', 'running', NOW - DAY);
    expect(receiver.sweep()).toBe(3);
    expect(receipts().map((row) => row.createdAt)).toEqual([NOW - DAY]);
  });
});

describe('a receipt’s kept answer', () => {
  it('is kept up to the wire’s largest answer, and not past it', () => {
    const fits = 'x'.repeat(WIRE_OUTCOME_MAX_BYTES - 2);
    expect(outcomeJsonOf(fits)).toBe(JSON.stringify(fits));
    expect(outcomeJsonOf(`${fits}x`)).toBeNull();
    // Counted in bytes, not characters.
    expect(outcomeJsonOf('é'.repeat(WIRE_OUTCOME_MAX_BYTES / 2))).toBeNull();
  });
});
