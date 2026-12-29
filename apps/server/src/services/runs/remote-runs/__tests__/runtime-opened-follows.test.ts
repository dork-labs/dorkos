/**
 * The marks a turn takes when another computer's runtime opened it by itself
 * (spec `space-computer-contract` §5.2 item 6, O8 and C1; step W17): those of
 * the turns of its chat it may follow, over the real run record.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunFact, RunStatus } from '@dorkos/shared/turn-port';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import {
  decideLeftoverRun,
  stopLeftoverRun,
  type LeftoverStop,
} from '../../recovery/decide-leftover.js';
import { endLostContact } from '../lost-contact.js';
import { RemoteLeases } from '../remote-lease.js';
import { remoteFactsOver } from './remote-fact-fakes.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const TEAMMATE = { roomId: 'room-made-up', authorId: 'author-made-up' };
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

let db: Db;
let store: RunStore;
let counter = 0;
const chat = () => `chat-marks-${(counter += 1)}`;

/** A run of the chat, put straight into `status`, owned by `owner`. */
function runOf(
  chatId: string,
  status: RunStatus,
  owner: string | null = remoteRunOwner(HOST, BOOT)
): TurnRun {
  const run = store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, ownerEpoch: owner })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const runtimeFact = (sessionId: string) => ({
  kind: 'started' as const,
  runId: ulid(NOW),
  sessionId,
  runtime: 'codex',
  runtimeTurnRef: 7,
  openedBy: 'runtime' as const,
  agentId: AGENT,
});

const apply = (fact: RunFact) =>
  remoteFactsOver(store, { hostOfChat: () => HOST }, createRunBackgroundWork(db, store)).apply(
    fact,
    { hostId: HOST, bootId: BOOT }
  );

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
});

describe('a turn the computer’s runtime opened by itself', () => {
  /** A run of the chat in `status`, started or not, with the marks it ended at. */
  const markedRun = (
    chatId: string,
    status: RunStatus,
    startedAt: number | null,
    frozenMarks: string | null = null
  ): TurnRun => {
    const run = runOf(chatId, status, status === 'queued' ? null : undefined);
    db.update(turnRuns)
      .set({
        frozenMarks,
        startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
      })
      .where(eq(turnRuns.id, run.id))
      .run();
    return run;
  };

  it.each<[string, (chatId: string) => void, object]>([
    [
      'the marked turn before a clean message in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{"outsider":true}');
        markedRun(chatId, 'queued', null);
      },
      { outsider: true },
    ],
    [
      'the outsider mark when a clean start goes back in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        markedRun(chatId, 'starting', null);
      },
      { outsider: true },
    ],
    [
      'the outsider mark when no run of the chat ever started',
      (chatId) => void markedRun(chatId, 'queued', null),
      { outsider: true },
    ],
    [
      'no mark of a message that only waits in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        store.frozen.setMarks(markedRun(chatId, 'queued', null).id, '{"outsider":true}');
      },
      {},
    ],
    [
      'the outsider mark when a clean message in line was sent before',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        store.frozen.keepBounds(markedRun(chatId, 'queued', null).id, '{}');
      },
      { outsider: true },
    ],
    [
      'the turn that started last, though it was in line first',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 1, '{"outsider":true}');
        markedRun(chatId, 'settled', NOW - 2, '{}');
      },
      { outsider: true },
    ],
    [
      'the outsider mark after a clean run that lost contact before its start was seen',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        const starting = markedRun(chatId, 'starting', null);
        endLostContact({
          runs: store,
          leases: new RemoteLeases(() => 0),
          bootAt: -1e9,
          release: () => {},
        });
        expect(store.get(starting.id)!.endingDetail.assumedHandedOver).toBe(true);
      },
      { outsider: true },
    ],
    [
      'the outsider mark and a cancelled start’s own marks when a stop ended it unseen',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        const starting = markedRun(chatId, 'starting', null);
        store.frozen.setMarks(starting.id, JSON.stringify({ teammate: [TEAMMATE] }));
        store.annotate(starting.id, {
          endingDetail: { stopRequests: [{ at: new Date(NOW).toISOString(), via: 'stop' }] },
        });
        expect(stopLeftoverRun(store, starting.id, remoteRunOwner(HOST, BOOT), 'stopped')).toBe(
          'stopped'
        );
      },
      { outsider: true, teammate: [TEAMMATE] },
    ],
    [
      'no mark after a clean turn, whatever an older one had',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{"outsider":true}');
        markedRun(chatId, 'settled', NOW - 1, '{}');
      },
      {},
    ],
  ])('carries %s (C1)', (_case, seed, marks) => {
    const chatId = chat();
    seed(chatId);
    const fact = runtimeFact(chatId);
    expect(apply(fact)).toBe(true);
    expect(JSON.parse(store.frozen.of(fact.runId)!.startMarks!)).toEqual(marks);
  });

  it.each([
    [
      'joins the marks of an earlier turn whose background work may still report',
      NOW - 1_000,
      true,
    ],
    ['leaves out one whose background work is past its deadline', NOW - 5 * 60 * 60_000, false],
  ])('%s (C1)', (_case, endedAt, joined) => {
    const chatId = chat();
    const first = runOf(chatId, 'running');
    createRunBackgroundWork(db, store).register({
      kind: 'background_work_registered',
      actor: { kind: 'agent', agentId: AGENT },
      at: NOW,
      runId: first.id,
      backgroundWorkId: 'helper-1',
      workKind: 'bash',
      label: 'Build',
      startedAt: NOW,
    });
    const over = (runId: string, frozenMarks: string, at: number) => {
      const iso = new Date(at).toISOString();
      db.update(turnRuns)
        .set({ status: 'settled', frozenMarks, startedAt: iso, endedAt: iso })
        .where(eq(turnRuns.id, runId))
        .run();
    };
    over(first.id, '{"outsider":true}', endedAt);
    over(runOf(chatId, 'settled').id, '{}', NOW);
    const fact = runtimeFact(chatId);
    expect(apply(fact)).toBe(true);
    expect(JSON.parse(store.frozen.of(fact.runId)!.startMarks!)).toEqual(
      joined ? { outsider: true } : {}
    );
  });

  it.each<[string, Partial<TurnRun>, number, object]>([
    ['lost contact a moment ago', { ending: 'lost_contact' }, 2_000, { outsider: true }],
    [
      'was ended a moment ago with facts owed',
      { ending: 'stopped', endingDetail: { factsOwed: true } },
      2_000,
      { outsider: true },
    ],
    ['lost contact past the deadline', { ending: 'lost_contact' }, 5 * 60 * 60_000, {}],
  ])(
    'after a clean turn, weighs an earlier one that %s: its work may still report',
    (_case, over, ago, marks) => {
      const chatId = chat();
      const ended = (run: Partial<TurnRun>, at: number) => {
        const iso = new Date(at).toISOString();
        const { id } = runOf(chatId, 'settled');
        db.update(turnRuns)
          .set({ frozenMarks: '{}', startedAt: iso, endedAt: iso, ending: run.ending })
          .where(eq(turnRuns.id, id))
          .run();
        if (run.endingDetail) store.annotate(id, { endingDetail: run.endingDetail });
      };
      ended(over, NOW - ago);
      ended({ ending: 'completed' }, NOW - 1_000);
      const fact = runtimeFact(chatId);
      expect(apply(fact)).toBe(true);
      expect(JSON.parse(store.frozen.of(fact.runId)!.startMarks!)).toEqual(marks);
    }
  );

  /** A run of the chat an earlier boot left `status`, asked to stop. */
  function leftover(chatId: string, status: 'started' | 'running'): string {
    const { id } = runOf(chatId, status);
    db.update(turnRuns)
      .set({ startedAt: new Date(NOW - 1_000).toISOString() })
      .where(eq(turnRuns.id, id))
      .run();
    store.annotate(id, {
      endingDetail: { stopRequests: [{ at: new Date(NOW).toISOString(), via: 'stop' }] },
    });
    return id;
  }

  const startMarksOf = (runId: string) => JSON.parse(store.frozen.of(runId)!.startMarks ?? '{}');

  it.each<['started' | 'running', LeftoverStop]>([
    ['started', 'stopped'],
    ['running', 'stopped'],
    ['started', 'chat_ended'],
    ['running', 'chat_ended'],
  ])('carries the outsider mark after a %s run ended as %s with facts owed', (status, why) => {
    const chatId = chat();
    const before = leftover(chatId, status);
    expect(stopLeftoverRun(store, before, remoteRunOwner(HOST, BOOT), why)).toBe(why);
    const fact = runtimeFact(chatId);
    expect(apply(fact)).toBe(true);
    expect(startMarksOf(fact.runId)).toEqual({ outsider: true });
  });

  it('carries no mark after a run that died once all its facts had arrived', () => {
    const chatId = chat();
    const before = leftover(chatId, 'running');
    expect(decideLeftoverRun(store, before, remoteRunOwner(HOST, BOOT))).toBe('ended');
    const fact = runtimeFact(chatId);
    expect(apply(fact)).toBe(true);
    expect(startMarksOf(fact.runId)).toEqual({});
  });

  it('is the only turn that takes it: a message sent after such a run starts with none', () => {
    const chatId = chat();
    stopLeftoverRun(store, leftover(chatId, 'running'), remoteRunOwner(HOST, BOOT), 'stopped');
    const { agentId: _agent, ...own } = runtimeFact(chatId);
    const next = runOf(chatId, 'starting').id;
    expect(apply({ ...own, runId: next, openedBy: 'caller' })).toBe(true);
    expect(store.get(next)!.status).toBe('started');
    expect(startMarksOf(next)).toEqual({});
  });
});
