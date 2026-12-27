/** DOR-1692: a disconnected computer can still have committed the chat. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createDb,
  extensionStartIntents,
  runMigrations,
  sessionMetadata,
  type Db,
} from '@dorkos/db';
import { bindSessionWrite } from '../../core/runtime-seam/bind-session-write.js';
import { SessionStartedByStore } from '../../conversations/chat-origin/session-started-by-store.js';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';
import { holdRunStopper } from '../../session/turn-port/run-events.js';
import { extensionComputer, extensionHome } from './extension-start-computer.fixture.js';
import { ExtensionStartIntents } from '../extension-start/intents.js';
import { requestOf } from '../effects/handlers/start-turn.js';
import { StartPayloadSchema } from '../effects/start-payload.js';
import { EFFECT_MAX_ATTEMPTS } from '../effects/worker.js';
import { createRunFactsSink, createRunRecord, type RunRecord } from '../index.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../rooms/reseat/required-launch-store.js';

let place: ReturnType<typeof extensionHome>['place'];
let root: string;
let db: Db;
let desk: Db;
let record: RunRecord;
let source: ExtensionStartIntents;
let destination: ReturnType<typeof extensionHome>['destination'];
let now: number;
let connected: ComputerTurnPort | undefined;

function open() {
  db = createDb(join(root, 'space.db'));
  desk = createDb(join(root, 'computer.db'));
  runMigrations(db);
  runMigrations(desk);
  record = createRunRecord(db, {
    epoch: randomUUID(),
    now: () => now,
    ownerHolds: () => true,
    computer: () => connected,
    extensionStarts: () => source,
  });
  ({ place, source, destination } = extensionHome(db, desk, record));
  connected = connect().face;
}

function close() {
  db.$client.close();
  desk.$client.close();
}

beforeEach(() => {
  now = Date.now();
  root = mkdtempSync(join(tmpdir(), 'start-intent-'));
  open();
});
afterEach(() => {
  close();
  rmSync(root, { recursive: true, force: true });
});

function started(runId: string, sessionId: string) {
  createRunFactsSink(record.store).report({
    kind: 'started',
    runId,
    sessionId,
    openedBy: 'caller',
    runtime: 'opencode',
    runtimeTurnRef: 1,
  });
}

// Attach only at the real fresh-starter callback. A keyed retry skips that callback.
function enqueue(sessionId = randomUUID()) {
  const sourceRef = `start-work:${sessionId}`;
  const prompt = 'Read the sample checklist.';
  return new SessionStartedByStore(db).enqueueExtension(
    {
      sessionId,
      kind: 'extension',
      extensionId: 'sample',
      originExtensionId: 'sample',
      startedBySessionId: null,
      reason: 'Sample',
      createdAt: new Date().toISOString(),
      prompt,
    },
    (recordExtensionStarter) =>
      record.port.start(
        {
          sessionId,
          sourceRef,
          startKey: sourceRef,
          origin: { kind: 'extension-start' },
          tier: 'owner',
          content: prompt,
        },
        { recordExtensionStarter }
      ).runId
  );
}

it('reserves once and retires an unsent start locally', () => {
  const sessionId = randomUUID();
  const runId = enqueue(sessionId);
  const start = source.get(runId)!;
  expect(start).toMatchObject({
    ...place,
    sessionId,
    extensionId: 'sample',
    runId,
    attempt: 1,
    state: 'reserved',
  });
  connected = undefined;
  expect(enqueue(sessionId)).toBe(runId);
  expect(source.get(runId)).toEqual(start);
  expect(() => record.store.transaction(() => source.offer(start))).toThrow('own its commit');
  expect(() => source.retire(start, 'stopped')).toThrow('requires a run transaction');
  expect(record.starts.cancel(start.runId, 'stopped')).toBe(true);
  expect(source.offer(start)).toBe('revoked');
});

it('reserves nothing without a destination or when the start effect cannot commit', () => {
  const sessionId = randomUUID();
  connected = undefined;
  expect(() => enqueue(sessionId)).toThrow('destination');
  connected = connect().face;
  db.$client.exec(`
    CREATE TEMP TRIGGER refuse_start BEFORE INSERT ON turn_effects
    BEGIN SELECT RAISE(ABORT, 'No effect'); END
  `);
  expect(() => enqueue(sessionId)).toThrow();
  expect(db.select().from(extensionStartIntents).all()).toEqual([]);
  expect(record.port.list(sessionId)).toEqual([]);
  expect(new SessionStartedByStore(db).get(sessionId)).toBeNull();
});

const connect = () => extensionComputer(desk, destination, place);

function loseReply<T extends unknown[]>(send: (...args: T) => Promise<unknown>) {
  return async (...args: T): Promise<never> => {
    await send(...args);
    throw new Error('Disconnected before reply');
  };
}

function handover() {
  const local = connect();
  connected = local.face;
  const run = record.store.get(enqueue())!;
  const payload = StartPayloadSchema.parse(record.effects.openStartOf(run.id)!.payload);
  const request = requestOf(run, run.origin!, record.port.wordsOf(run)!, payload, { go: true });
  return { ...local, request };
}

it('keeps a lost delivery pending and reads the committed birth on retry without another dispatch', async () => {
  const { computer, request, dispatched } = handover();
  const lost = { ...computer, send: loseReply(computer.send) };
  expect(await source.handOver(request, lost)).toEqual({ outcome: 'pending' });
  expect(dispatched).toEqual([request.sessionId]);
  expect(source.get(request.runId)?.state).toBe('offered');
  expect(
    await source.handOver(request, {
      ...computer,
      send: async (_, start) => ({ start: { ...start, generation: 'other' }, outcome: 'consumed' }),
    })
  ).toEqual({ outcome: 'pending' });
  expect(await source.handOver(request, computer)).toMatchObject({ outcome: 'consumed' });
  expect(dispatched).toEqual([request.sessionId]);
  expect(record.store.get(request.runId)?.status).toBe('queued');
});

it('waits for a turn fact after the admitted worker loses the birth reply', async () => {
  const { computer, face, request, dispatched } = handover();
  const { runId, sessionId } = request;
  let sends = 0;
  connected = {
    ...face,
    extensionStart: {
      ...computer,
      send: async (input, start) => {
        const reply = await computer.send(input, start);
        sends++;
        if (sends === 1) throw new Error('Lost reply');
        return reply;
      },
    },
  };
  const pass = async () => {
    now = record.effects.openStartOf(runId)!.availableAt;
    await record.worker.runOnce();
  };
  await pass();
  expect(source.get(runId)?.state).toBe('offered');
  expect(destination.outcome(source.get(runId)!)).toBe('consumed');
  await pass();
  expect(record.effects.openStartOf(runId)?.state).toBe('pending');
  expect(record.store.get(runId)?.status).toBe('queued');
  expect(source.get(runId)).toMatchObject({ state: 'consumed', retirementReason: null });
  await pass();
  expect(sends).toBe(2);
  started(runId, sessionId);
  expect(source.get(runId)?.state).toBe('consumed');
  expect(record.store.get(runId)?.status).toBe('started');
  expect(record.effects.openStartOf(runId)).toBeUndefined();
  expect(dispatched).toEqual([sessionId]);
  expect(desk.select().from(sessionMetadata).all()).toHaveLength(1);
});

it.each(['during', 'after'])('keeps a single Stop asked %s handover', async (when) => {
  const { computer, request, beforeBind } = handover();
  const { runId } = request;
  const stop = () => record.starts.cancel(runId, 'stopped');
  if (when === 'during') beforeBind(stop);
  await record.worker.runOnce();
  if (when === 'after') {
    expect(record.effects.openStartOf(runId)?.state).toBe('leased');
    expect(source.get(runId)).toMatchObject({ state: 'consumed', retirementReason: null });
    expect(stop()).toBe(false);
  }
  expect(source.get(runId)).toMatchObject({ state: 'retiring', retirementReason: 'stopped' });
  createRunFactsSink(record.store).dispatcher.launchBegins(runId);
  expect(await source.reconcileRetirement(runId, computer)).toEqual({ outcome: 'pending' });
  started(runId, request.sessionId);
  const result = await source.reconcileRetirement(runId, computer);
  expect(result.stop?.runId).toBe(runId);
  expect(record.starts.cancel(runId, 'expired')).toBe(false);
  expect(source.get(runId)).toMatchObject({ state: 'consumed', retirementReason: 'stopped' });
  expect(record.store.get(runId)?.endingDetail.stopRequests).toHaveLength(1);
});

it('recovers the exact Stop after a lost reply and waits for confirmation', async () => {
  const { runId, sessionId } = handover().request;
  await record.worker.runOnce();
  await record.port.stop(runId, 'dork:agent:first');
  close();
  open();
  const { computer } = connect();
  await record.port.stop(runId, 'dork:agent:second');
  createRunFactsSink(record.store).dispatcher.launchBegins(runId);
  expect(await source.deliverStop(runId, computer)).toBe(false);
  started(runId, sessionId);
  const { stop } = await source.reconcileRetirement(runId, computer);
  let calls = 0;
  const release = holdRunStopper(runId, async () => ({
    outcome: ++calls === 1 ? 'unconfirmed' : 'acked',
    runtime: 'opencode',
  }));
  try {
    const lost = { ...computer, stop: loseReply(computer.stop) };
    expect(await source.deliverStop(runId, computer)).toBe(false);
    expect(record.store.get(runId)?.ending).toBeNull();
    expect(destination.stopped(source.get(runId)!)).toBeUndefined();
    expect(await source.deliverStop(runId, lost)).toBe(false);
    expect(destination.stopped(source.get(runId)!)?.outcome).toBe('acked');
    release();
    record.store.endTurn(record.store.get(runId)!, 'completed');
    await Promise.resolve(); // Let the after-commit watcher read this store before closing it.
    close();
    open();
    const next = connect();
    expect(source.stopping()).toMatchObject([{ runId, pendingStopAt: stop!.at }]);
    expect(source.stopping(runId)).toEqual([]);
    next.setPlace({ ...place, computerId: 'other-desk' });
    expect(await source.deliverStop(runId, next.computer)).toBe(false);
    next.setPlace(place);
    expect(record.store.get(runId)?.ending).toBe('completed');
    expect(await source.deliverStop(runId, next.computer)).toBe(true);
    expect(source.stopping()).toEqual([]);
    expect(record.store.get(runId)?.ending).toBe('stopped');
    expect(record.store.get(runId)?.endingDetail.stopRequests).toEqual([
      { via: 'stop', at: stop!.at, by: 'dork:agent:first', outcome: 'acked' },
    ]);
    expect(await source.deliverStop(runId, next.computer)).toBe(false);
    expect(calls).toBe(2);
  } finally {
    release();
  }
});

it('requires the same destination at admission, handover and first bind', async () => {
  const { computer, request, dispatched, setPlace, beforeBind } = handover();
  setPlace();
  expect(await source.handOver(request, computer)).toEqual({ outcome: 'pending' });
  setPlace({ ...place, computerId: 'other-desk' });
  expect(await source.handOver(request, computer)).toEqual({ outcome: 'pending' });
  expect(source.get(request.runId)?.state).toBe('reserved');
  setPlace(place);
  beforeBind(() => setPlace());
  expect(await source.handOver(request, computer)).toEqual({ outcome: 'pending' });
  expect(source.get(request.runId)?.state).toBe('offered');
  expect(desk.select().from(sessionMetadata).all()).toEqual([]);
  expect(dispatched).toEqual([]);
  const start = source.get(request.runId)!;
  record.starts.expire(request.runId);
  setPlace(place);
  expect(await source.handOver(request, computer)).toEqual({ outcome: 'pending' });
  expect(source.retiring()).toEqual([{ ...start, state: 'retiring', retirementReason: 'expired' }]);
});

it('keeps a possibly delivered start pending when the worker exhausts its retries', async () => {
  const id = enqueue();
  connected = undefined;
  expect(source.offer(source.get(id)!)).toBe('offered');
  for (let i = 0; i < EFFECT_MAX_ATTEMPTS; i += 1) {
    now = record.effects.openStartOf(id)!.availableAt;
    await record.worker.runOnce();
  }
  expect(record.effects.openStartOf(id)).toBeUndefined();
  expect(source.get(id)).toMatchObject({ state: 'retiring', retirementReason: 'start_failed' });
  expect(record.store.get(id)?.status).toBe('queued');
});

it('recovers an offered orphan without changing ordinary rowless cancellation', () => {
  const start = source.get(enqueue())!;
  source.offer(start);
  record.effects.endStartOf(start.runId, 'done');
  const legacy = record.store.create({
    chatKey: randomUUID(),
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'extension-start' },
  });
  close();
  open();
  record.store.retireDeadRuns();
  expect(source.retiring()).toEqual([
    { ...start, state: 'retiring', retirementReason: 'start_lost' },
  ]);
  expect(record.store.get(start.runId)?.status).toBe('queued');
  expect(record.store.get(legacy.id)?.status).toBe('cancelled');
});

it('rolls back the source decision if the ordinary cancellation fails', async () => {
  const { computer, request, setPlace } = handover();
  const start = source.get(request.runId)!;
  source.offer(start);
  record.store.transaction(() => source.retire(start, 'expired'));
  setPlace({ ...place, computerId: 'another-desk' });
  expect((await computer.retire(start)).outcome).toBe('pending');
  expect(destination.outcome(start)).toBeUndefined();
  setPlace(place);
  const reconcile = (face = computer) => source.reconcileRetirement(start.runId, face);
  expect(
    await reconcile({
      ...computer,
      retire: async (offer) => ({ start: { ...offer, generation: 'old' }, outcome: 'revoked' }),
    })
  ).toEqual({ outcome: 'pending' });
  expect(
    await reconcile({
      ...computer,
      retire: async (offer) => {
        const reply = await computer.retire(offer);
        setPlace();
        return reply;
      },
    })
  ).toEqual({ outcome: 'pending' });
  setPlace(place);
  db.$client.exec(`
    CREATE TEMP TRIGGER refuse_ack BEFORE UPDATE OF status ON turn_runs
    BEGIN SELECT RAISE(ABORT, 'No decision'); END
  `);
  await expect(reconcile()).rejects.toThrow();
  expect(record.store.get(start.runId)?.status).toBe('queued');
  expect(record.effects.openStartOf(start.runId)).toBeDefined();
  expect(source.get(start.runId)?.state).toBe('retiring');
  db.$client.exec('DROP TRIGGER refuse_ack');
  let fields: string[] = [];
  expect(
    await reconcile({
      ...computer,
      retire: async (offer) => {
        fields = Object.keys(offer);
        return computer.retire(offer);
      },
    })
  ).toEqual({ outcome: 'revoked' });
  expect(fields).not.toContain('retirementReason');
  expect(fields).not.toContain('retirementBy');
  expect(fields).not.toContain('pendingStopAt');
  expect(record.store.get(start.runId)?.endingDetail.cancelledBecause).toBe('expired');
  expect(record.effects.openStartOf(start.runId)).toBeUndefined();
});

it('acknowledges a revoked start without cancelling an already cancelled run again', async () => {
  const { computer, request } = handover();
  const start = source.get(request.runId)!;
  source.offer(start);
  record.store.transaction(() => source.retire(start, 'stopped'));
  record.store.move(record.store.get(start.runId)!, 'cancelled', {
    endingDetail: { cancelledBecause: 'expired' },
  });
  const cancelled = record.store.get(start.runId);
  expect(await source.reconcileRetirement(start.runId, computer)).toEqual({
    outcome: 'revoked',
  });
  expect(record.store.get(start.runId)).toEqual(cancelled);
  expect(source.retiring()).toEqual([]);
});

it.each(['revoked', 'consumed'] as const)(
  'waits across expiry and restart until the original computer confirms %s',
  async (outcome) => {
    const start = source.get(enqueue())!;
    expect(source.offer(start)).toBe('offered');
    if (outcome === 'consumed') {
      expect(destination.offer(start)).toBe('offered');
      expect(
        bindSessionWrite(
          desk,
          start.sessionId,
          'opencode',
          { kind: 'extension-start' },
          undefined,
          {},
          {},
          undefined,
          destination.binding(start)
        )
      ).toBe(true);
    }
    record.starts.setDeadline(start.runId, now - 1);
    await record.worker.runOnce();
    expect(record.store.get(start.runId)?.status).toBe('queued');
    // The destination committed its decision, but its first answer never reached the source.
    const first = connect();
    expect(
      await source.reconcileRetirement(start.runId, {
        ...first.computer,
        retire: async (offer) => {
          await first.computer.retire(offer);
          throw new Error('Lost reply');
        },
      })
    ).toEqual({ outcome: 'pending' });
    expect(destination.outcome(start)).toBe(outcome);
    close();
    open();
    record.store.retireDeadRuns();
    expect(record.store.get(start.runId)?.status).toBe('queued');
    const pending = source.retiring()[0]!;
    expect(pending).toEqual({ ...start, state: 'retiring', retirementReason: 'expired' });
    expect(source.retiring(pending.runId)).toEqual([]);
    expect(new ExtensionStartIntents(db, record, 'other-space').retiring()).toEqual([]);
    expect(record.effects.openStartOf(pending.runId)).toBeUndefined();
    expect(record.starts.cancel(pending.runId, 'stopped')).toBe(false);
    expect(source.offer(pending)).toBe('retiring');
    const receipt = destination.retire(pending);
    if (receipt === 'conflict') throw new Error('Lost original start');
    const confirm = (reply = pending) =>
      record.store.transaction(() => source.acknowledge(reply, receipt));
    expect(confirm({ ...pending, computerId: 'another-desk' })).toBe('conflict');
    expect(confirm({ ...pending, generation: 'old' })).toBe('conflict');
    expect(() => source.acknowledge(pending, receipt)).toThrow('requires a run transaction');
    expect(source.retiring()).toEqual([pending]);
    expect(() =>
      record.store.transaction(() => {
        source.acknowledge(pending, receipt);
        throw new Error('Run decision rolled back');
      })
    ).toThrow('Run decision rolled back');
    expect(source.retiring()).toEqual([pending]);
    const { computer, dispatched } = connect();
    const recover = () => source.reconcileRetirement(start.runId, computer);
    if (outcome === 'consumed') {
      expect(await recover()).toEqual({ outcome: 'pending' });
      expect(source.retiring()).toEqual([pending]);
      expect(record.store.get(start.runId)?.status).toBe('queued');
      record.store.move(record.store.get(start.runId)!, 'starting', record.store.lease());
      expect(await recover()).toEqual({ outcome: 'pending' });
      started(start.runId, start.sessionId);
    }
    const answer = await recover();
    expect(answer.outcome).toBe(outcome);
    await recover();
    const run = record.store.get(start.runId)!;
    if (outcome === 'consumed') {
      expect(answer.stop).toMatchObject({ runId: start.runId, via: 'stop' });
      expect(run.status).toBe('started');
      expect(run.endingDetail.stopRequests).toEqual([{ via: 'stop', at: answer.stop!.at }]);
    } else {
      expect(answer.stop).toBeUndefined();
      expect(run.status).toBe('cancelled');
      expect(run.endingDetail.cancelledBecause).toBe('expired');
    }
    expect(dispatched).toEqual([]);
    expect(confirm()).toBe(outcome);
    expect(source.retiring()).toEqual([]);
    expect(source.offer(start)).toBe(outcome);
    expect(destination.offer(start)).toBe(outcome);
    expect(desk.select().from(sessionMetadata).all()).toHaveLength(outcome === 'consumed' ? 1 : 0);
  }
);
