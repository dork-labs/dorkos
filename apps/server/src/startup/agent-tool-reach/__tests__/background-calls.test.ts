/**
 * A run's level frozen with its ending, and its background calls metered from
 * their audit records (spec `computer-side-starts-alone` §5.1, conditions 2 and
 * 5; C11-3). The real run record and the real audit log.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { runReference } from '@dorkos/shared/turn-port';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  installRunRecord,
  uninstallRunRecord,
  type RunStore,
  type TurnRun,
} from '../../../services/runs/index.js';
import {
  createRunTurnLevels,
  freezingAtEnd,
  type FrozenTurnLevel,
} from '../../../services/runs/turn-levels/run-turn-levels.js';
import {
  BACKGROUND_TOOL_ACTION,
  countBackgroundCallsInto,
  recordBackgroundToolCall,
} from '../background-calls.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';
// Well before the audit log's own clock, so the elapsed time is real and positive.
const ENDED_AT = Date.parse('2026-01-05T12:00:00.000Z');
const TEAMMATE = { roomId: 'room-made-up-1', authorId: 'member-made-up-1' };

/** What the space side recorded the turn ended at; the level carries a mark, as recorded ones do. */
const RECORDED = {
  level: { asks: 'never', reach: 'full', outsider: true },
  marks: { outsider: true, teammate: [TEAMMATE] },
} as unknown as FrozenTurnLevel;

let db: Db;
let store: RunStore;
let levels: (run: TurnRun) => FrozenTurnLevel | undefined;
let log: AuditLog;

/** A run of `chat`, started and running under this boot. */
function runningRun(chat: string): TurnRun {
  const run = store.create({
    chatKey: chat,
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'room', externalAuthor: true },
  });
  db.update(turnRuns)
    .set({
      status: 'running',
      agentId: AGENT,
      runtime: 'claude-code',
      ownerEpoch: EPOCH,
      leaseUntil: ENDED_AT + 60_000,
      startedAt: new Date(ENDED_AT - 60_000).toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const frozen = (runId: string) => createRunTurnLevels(store).of(runId);

beforeEach(() => {
  db = createTestDb();
  levels = () => RECORDED;
  store = installRunRecord(db, {
    epoch: EPOCH,
    ownerHolds: () => true,
    now: () => ENDED_AT,
    turnLevelAtEnd: (run) => levels(run),
  });
  log = new AuditLog(db);
  initAuditTrail({
    log,
    accounts: new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => null }),
  });
});

afterEach(() => {
  uninstallRunRecord();
  resetAuditTrail();
});

describe('a run’s level, frozen as it ends', () => {
  it('keeps the level without its marks, and the marks, once', () => {
    const run = runningRun('chat-frozen-1');
    store.endTurn(run, 'completed');
    expect(frozen(run.id)).toMatchObject({
      level: { asks: 'never', reach: 'full' },
      marks: { outsider: true, teammate: [TEAMMATE] },
      backgroundCalls: 0,
    });
    expect(frozen(run.id)!.level).not.toHaveProperty('outsider');
  });

  it('freezes nothing for a turn whose level nobody recorded', () => {
    levels = () => undefined;
    const run = runningRun('chat-frozen-2');
    store.endTurn(run, 'completed');
    expect(frozen(run.id)).toBeUndefined();
  });

  it('takes in the run’s starting mark: the frozen marks hold it and the turn’s own', () => {
    const run = runningRun('chat-frozen-3');
    // The origin's starting mark, as the run's insert writes it (`marks`), and a mid-turn mark.
    db.update(turnRuns).set({ marks: '{"outsider":true}' }).where(eq(turnRuns.id, run.id)).run();
    levels = () => ({ level: RECORDED.level, marks: { teammate: [TEAMMATE] } });
    store.endTurn(store.get(run.id)!, 'completed');
    expect(frozen(run.id)!.marks).toEqual({ outsider: true, teammate: [TEAMMATE] });
  });

  it('is written once: no patch, move, re-key or second end changes it', () => {
    const run = runningRun('chat-frozen-4');
    store.endTurn(run, 'completed');
    const before = frozen(run.id);
    const forged = { frozenLevel: '{"asks":"never","reach":"everything"}', frozenMarks: '{}' };
    store.annotate(run.id, { waitingOnPerson: true, ...forged } as never);
    store.move(store.get(run.id)!, 'settled', forged as never);
    store.rekeyChat('chat-frozen-4', 'chat-frozen-4-rekeyed');
    // A second end through the same freeze point keeps the first.
    const looser = { level: { asks: 'never', reach: 'everything' }, marks: {} } as never;
    freezingAtEnd(
      () => store,
      () => ENDED_AT,
      () => looser,
      () => {}
    )(store.get(run.id)!);
    expect(frozen(run.id)).toEqual(before);
  });

  it('freezes nothing when the run’s starting mark is unreadable, so its helpers are refused', () => {
    const run = runningRun('chat-frozen-6');
    db.update(turnRuns).set({ marks: 'not json' }).where(eq(turnRuns.id, run.id)).run();
    store.endTurn(store.get(run.id)!, 'completed');
    expect(frozen(run.id)).toBeUndefined();
  });

  it('freezes only an ended run: an early freeze writes nothing, and the end still freezes', () => {
    const run = runningRun('chat-frozen-7');
    const looser = { level: { asks: 'never', reach: 'everything' }, marks: {} } as never;
    freezingAtEnd(
      () => store,
      () => ENDED_AT,
      () => looser,
      () => {}
    )(store.get(run.id)!);
    expect(frozen(run.id)).toBeUndefined();
    store.endTurn(store.get(run.id)!, 'completed');
    expect(frozen(run.id)?.level).toMatchObject({ asks: 'never', reach: 'full' });
  });

  it('keeps the run’s starting mark: a patch can add it, never clear it', () => {
    const run = runningRun('chat-frozen-8');
    store.annotate(run.id, { marks: '{"outsider":true}' } as never);
    store.annotate(run.id, { waitingOnPerson: true, marks: null } as never);
    const stored = db
      .select({ marks: turnRuns.marks })
      .from(turnRuns)
      .where(eq(turnRuns.id, run.id));
    expect(stored.get()?.marks).toBe('{"outsider":true}');
  });

  it('reads as none when either frozen field is missing on an ended run', () => {
    const run = runningRun('chat-frozen-5');
    store.endTurn(run, 'completed');
    db.update(turnRuns).set({ frozenMarks: null }).where(eq(turnRuns.id, run.id)).run();
    // Never `marks` alone, never the level now: no frozen level at all, so its helpers are refused.
    expect(frozen(run.id)).toBeUndefined();
  });
});

describe('a background call, recorded and metered', () => {
  it('links its run and item, carries origin and marks, and is counted from the record', () => {
    log.observe(countBackgroundCallsInto());
    const run = runningRun('chat-metered-1');
    store.endTurn(run, 'completed');
    const ended = store.get(run.id)!;
    const event = recordBackgroundToolCall({
      run: ended,
      frozen: frozen(run.id)!,
      backgroundWorkId: 'agent-helper-1',
      tool: 'probe_read',
      runtime: 'claude-code',
      agentId: AGENT,
      outcome: 'ok',
    });
    expect(event).toMatchObject({
      action: BACKGROUND_TOOL_ACTION,
      source: { turnId: run.id, sessionId: 'chat-metered-1' },
      links: { causedBy: 'helper:agent-helper-1', refs: [runReference(run.id)] },
      reason: expect.stringMatching(/room, from off this computer.*outside words.*teammate/),
    });
    // Written by the space side from that record: one call, timed from the run's end.
    const elapsed = Date.parse(event!.at) - ENDED_AT;
    expect(frozen(run.id)).toMatchObject({ backgroundCalls: 1, backgroundElapsedMs: elapsed });
  });
});
