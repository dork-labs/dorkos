/**
 * A waiting run whose chat stays on the computer its agent left (spec
 * `space-computer-contract` §9; step W20), through both hand-over doors on a
 * real run record: it ends with one card, only once the move is over, and
 * words a person can see stay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql, turnEffects, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { wakeStartKey, type StartTurnInput, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { remoteHandTo, type RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import type { StartTurnDeps } from '../../effects/handlers/start-turn.js';
import { WAKE_NOT_DELIVERED_ENTRIES } from '../../effects/wake-not-delivered.js';
import type { TurnEffect } from '../../effects/effect-store.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { leaveToRemote } from '../remote-elsewhere.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const [HOST, OTHER] = ['H01', 'H02'].map((id) => `dork:host:01KJXYKJYW4N8QGQ5W4GB6Y${id}`);
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const NOW = 1_000_000;

/** Where the agent is, and which side its chat runs on. */
let place: { hostId: string; computerId: string; moving: boolean } | null;
let side: 'home' | 'computer';
let db: Db;
let record: RunRecord;
let remote: RemoteStartDeps;

beforeEach(() => {
  db = createTestDb();
  [place, side] = [{ hostId: OTHER!, computerId: 'c2', moving: false }, 'computer'];
  remote = {
    placementOf: () => place,
    bindingOf: () => (side === 'computer' ? { hostId: HOST, agentId: AGENT } : undefined),
    boundHere: () => side === 'home',
    untoldAnswers: { spendUnused: () => false, record: () => {} },
    computerOfHost: () => 'c1',
    agentOfChat: () => AGENT,
    queue: new RemoteChatQueue(db),
    stateOf: () => ({ present: false, agreed: [], bootId: null, outboxFull: false }),
  } as unknown as RemoteStartDeps;
  record = createRunRecord(db, { epoch: 'boot', ownerHolds: () => true, now: () => NOW, remote });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.$client.close();
});

/** Save a start in the chat. */
const start = (input: Partial<StartTurnInput>) =>
  record.port.start({
    sessionId: CHAT,
    agentId: AGENT,
    content: 'Go on.',
    origin: { kind: 'resume' },
    tier: 'owner',
    ...input,
  }).runId;

/** Ask the worker's door, or a hand-over now's, to let a run go. */
type Door = (runId: string) => unknown;
const worker: Door = (runId) =>
  remoteHandTo(
    { runs: record.store, starts: record.starts, remote } as unknown as StartTurnDeps,
    { attempts: 0 } as TurnEffect,
    { now: () => NOW } as never,
    { runId, sessionId: CHAT, agentId: AGENT, origin: run(runId).origin } as TurnStartRequest
  );
const now: Door = (runId) => leaveToRemote(remote, record.starts, record.store.get(runId)!);

const run = (runId: string) => record.store.get(runId)!;
const cards = () =>
  db
    .select()
    .from(turnEffects)
    .where(sql`${turnEffects.kind} = 'notify_person'`)
    .all()
    .map((row) => JSON.parse(row.payloadJson) as { what: string; where: string });

describe.each([
  ['the worker', worker],
  ['a hand-over now', now],
])('through %s', (_name, letGo) => {
  it.each([
    ['another computer', 'computer', { hostId: OTHER!, computerId: 'c2', moving: false }],
    ['another computer, its agent back home', 'computer', null],
    ['this home', 'home', { hostId: HOST!, computerId: 'c1', moving: false }],
  ] as const)('ends a wake whose chat stays on %s, with one card', async (_where, on, at) => {
    [side, place] = [on, at];
    const runId = start({ startKey: wakeStartKey('background', 'one') });
    await letGo(runId);
    expect(run(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'chat_left_behind' },
    });
    expect(cards()).toEqual([expect.objectContaining({ what: 'background', where: on })]);
    expect(record.effects.openStartOf(runId)).toBeUndefined();
    // The next one of its kind in that chat says nothing new.
    const again = start({ startKey: wakeStartKey('background', 'two') });
    await letGo(again);
    expect(run(again).status).toBe('cancelled');
    expect(cards()).toHaveLength(1);
  });

  it.each([
    ['computer', { hostId: OTHER!, computerId: 'c2' }, { hostId: HOST!, computerId: 'c1' }],
    ['home', { hostId: HOST!, computerId: 'c1' }, null],
  ] as const)(
    'ends nothing in a chat on the %s while its agent is being moved, and only a finished move ends it',
    async (on, going, undone) => {
      [side, place] = [on, { ...going, moving: true }];
      const runs = ['one', 'two'].map((id) => start({ startKey: wakeStartKey('signin', id) }));
      for (const id of runs) await letGo(id);
      expect(runs.map((id) => run(id).status)).toEqual(['queued', 'queued']);
      expect(cards()).toEqual([]);

      // Undone: the agent is back with its chat, which can take a turn again.
      place = undone && { ...undone, moving: false };
      await letGo(runs[0]!);
      expect(run(runs[0]!).status).toBe('queued');
      // Finished: the chat stays where it was.
      place = { ...going, moving: false };
      await letGo(runs[1]!);
      expect(run(runs[1]!).status).toBe('cancelled');
      expect(cards()).toHaveLength(1);
    }
  );

  it('keeps a person’s typed words in the chat, and ends a hand-back that only looks typed', async () => {
    // Only a chat on this home ever had this home's browser.
    [side, place] = ['home', { hostId: HOST!, computerId: 'c1', moving: false }];
    const typed = start({ origin: { kind: 'interactive' } });
    const handBack = start({
      origin: { kind: 'interactive' },
      startKey: wakeStartKey('hand-back', 'one'),
    });
    for (const id of [typed, handBack]) await letGo(id);
    expect(run(typed)).toMatchObject({ status: 'queued', waitReason: 'bound_elsewhere' });
    expect(remote.queue.list(CHAT).map((row) => row.id)).toEqual([typed]);
    expect(run(handBack).status).toBe('cancelled');
    expect(cards()).toEqual([expect.objectContaining({ what: 'hand-back' })]);
  });

  it('keeps typed words whose saved start no longer reads', async () => {
    const runId = start({ origin: { kind: 'interactive' } });
    record.effects.rewriteStartOf(runId, { content: 'Go on.', chatBox: 'garbled' });
    await letGo(runId);
    expect(run(runId).status).toBe('queued');
    expect(cards()).toEqual([]);
  });

  it('ends an agent’s start whose words nobody can see, with a card', async () => {
    const runId = start({ origin: { kind: 'agent-launch' } });
    expect(record.port.wordsOf(run(runId))).toBe('Go on.');
    await letGo(runId);
    expect(run(runId).status).toBe('cancelled');
    expect(cards()).toHaveLength(1);
  });

  it('leaves a command to its caller, who takes it back', async () => {
    const runId = start({
      origin: { kind: 'interactive' },
      content: undefined,
      commandIntent: { id: 'compact' },
    });
    await letGo(runId);
    expect(run(runId).status).toBe('queued');
    expect(cards()).toEqual([]);
  });

  it('leaves a room’s turn waiting', async () => {
    const runId = start({ origin: { kind: 'room', externalAuthor: false } });
    await letGo(runId);
    expect(run(runId)).toMatchObject({ status: 'queued', waitReason: 'bound_elsewhere' });
    expect(cards()).toEqual([]);
  });

  it('ends a schedule’s run with no card, for its own row says why', async () => {
    const runId = start({ origin: { kind: 'schedule' } });
    await letGo(runId);
    expect(run(runId).status).toBe('cancelled');
    expect(cards()).toEqual([]);
  });

  it('writes no card for a run it could not end', async () => {
    const runId = start({});
    vi.spyOn(record.starts, 'cancel').mockReturnValue(false);
    await letGo(runId);
    expect(run(runId).status).toBe('queued');
    expect(cards()).toEqual([]);
  });
});

it('asks again where the chat stays in the write that ends the run', () => {
  const runId = start({});
  expect(record.starts.endLeftBehind(runId, () => null, remote.untoldAnswers)).toBe(false);
  expect(run(runId).status).toBe('queued');
});

it('ends no run whose card cannot be saved', () => {
  const runId = start({});
  vi.spyOn(record.effects, 'insert').mockImplementation(() => {
    throw new Error('disk full');
  });
  expect(() => now(runId)).toThrow('disk full');
  expect(run(runId).status).toBe('queued');
});

it('tells of a later stay of the same chat again', () => {
  const end = (event: string) => now(start({ startKey: wakeStartKey('background', event) }));
  end('one');
  let turn = record.store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  turn = record.store.move(turn, 'starting', record.store.lease());
  record.store.move(turn, 'started', {
    runtime: 'test-mode',
    runtimeTurnRef: 1,
    startedAt: record.store.stamp(),
  });
  end('two');
  expect(cards()).toHaveLength(2);
});

it.each([
  ['computer', { computerName: 'Garage box' }, 'Garage box'],
  ['computer', {}, 'another computer'],
  ['home', {}, 'your main computer'],
] as const)('names where the chat stays (%s, %o)', (where, staysOn, name) => {
  const chat = { sessionId: CHAT, what: 'signin', lastTurn: 'none', where, staysOn };
  const payload = { ...chat, sessionLabel: 'workshop' };
  const card = WAKE_NOT_DELIVERED_ENTRIES['wake.expired'];
  expect(card.title(payload)).toBe('workshop couldn’t carry on');
  expect(card.body!(payload)).toBe(
    `Its agent moved, but the chat stays on ${name}. Start a new chat.`
  );
});
