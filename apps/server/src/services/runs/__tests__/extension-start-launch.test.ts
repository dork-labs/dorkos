import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { sessionMessageQueue } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { noteTurnBoundary, schedulePump } from '../../session/message-dispatcher/pump.js';
import { inFlight, launching, pending } from '../../session/message-dispatcher/state.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { getRunRecord, installRunRecord } from '../index.js';
import { extensionHome, extensionStarter } from './extension-start-computer.fixture.js';
import * as h from './hand-over-now.fixture.js';

h.useHandOverNow();

async function behindSummary() {
  const db = createTestDb();
  onTestFinished(() => {
    db.$client.close();
  });
  installRunRecord(db, {
    epoch: randomUUID(),
    computer: () => face,
    extensionStarts: () => source,
  });
  const record = getRunRecord()!;
  const { source, place, destination } = extensionHome(db, h.db, record);
  const face = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
    extensionStart: { current: () => place, receipts: destination },
  });
  const { id, sessionId } = await extensionStarter(db, record, h.ROOT, h.inner.type)('sample');
  h.chats.push(sessionId);
  inFlight.set(sessionId, {
    clientId: 'summary',
    token: Symbol('summary'),
    startedAt: Date.now(),
    sawTurnStart: false,
  });
  await record.worker.runOnce();
  expect(pending.has(id)).toBe(true);
  expect(h.db.select().from(sessionMessageQueue).all()).toEqual([]);
  expect(destination.outcome(source.get(id)!)).toBe('consumed');
  function release() {
    inFlight.delete(sessionId);
    schedulePump(sessionId);
  }
  return { id, sessionId, record, source, destination, release, computer: face.extensionStart! };
}

it('withdraws the first send behind a summary even if the source loses the reply', async () => {
  const { id, record, source, destination, release, computer } = await behindSummary();
  await record.port.stop(id, 'person-one');
  const lost = await source.reconcileRetirement(id, {
    ...computer,
    retire: async (offer) => {
      await computer.retire(offer);
      throw new Error('Lost reply');
    },
  });
  expect(lost.outcome).toBe('pending');
  release();
  await vi.waitFor(() => {
    expect(pending.has(id)).toBe(false);
    expect(!launching.has(id) || h.answered.length > 0).toBe(true);
  });
  await h.settle();
  expect(h.answered).toEqual([]);
  expect(h.inner.sendMessage).not.toHaveBeenCalled();
  expect(source.get(id)).toMatchObject({ state: 'retiring', retirementBy: 'person-one' });
  expect(record.store.get(id)?.status).not.toBe('cancelled');
  expect(await source.reconcileRetirement(id, computer)).toEqual({ outcome: 'withdrawn' });
  expect(destination.outcome(source.get(id)!)).toBe('consumed');
  expect(record.store.get(id)?.status).toBe('cancelled');
});

it('asks for Stop when the runtime got the first send before withdrawal', async () => {
  const { id, record, source, release, computer } = await behindSummary();
  release();
  await vi.waitFor(() => expect(h.answered).toEqual(['Say hello.']));
  expect(h.inner.sendMessage).toHaveBeenCalledTimes(1);
  // A mini app's words reach the runtime marked as not the owner's (`wordsFromOrigin`).
  expect(h.inner.sendMessage.mock.calls[0]![2]).toMatchObject({ wordsFrom: 'outside' });
  await record.port.stop(id, 'person-one');
  expect(await source.reconcileRetirement(id, computer)).toMatchObject({
    outcome: 'consumed',
    stop: { runId: id },
  });
  expect(record.store.get(id)?.status).not.toBe('cancelled');
});

const waitingOn = () => ({
  reason: 'background-work' as const,
  holding: { agents: 1, shells: 0, other: 0 },
  pins: ['cwd'],
  since: Date.now(),
  releaseAt: Date.now() + 60_000,
});

it('retries the same rowless plan once its runtime releases a confirmed hold', async () => {
  const { id, sessionId, release } = await behindSummary();
  h.inner.holdDispatch.mockReturnValueOnce(waitingOn());
  release();
  await vi.waitFor(() => expect(pending.get(id)?.held).toBeDefined());
  expect(h.answered).toEqual([]);
  noteTurnBoundary(sessionId);
  await vi.waitFor(() => expect(h.answered).toEqual(['Say hello.']));
  expect(h.inner.sendMessage).toHaveBeenCalledTimes(2);
});

it('keeps Stop pending during dispatch until a clean hold permits withdrawal', async () => {
  const { id, sessionId, record, source, release, computer } = await behindSummary();
  let answer: string | undefined;
  h.inner.sendMessage.mockImplementationOnce(async function* (_id, _content, opts) {
    await record.port.stop(id, 'person-one');
    answer = (await source.reconcileRetirement(id, computer)).outcome;
    opts?.dispatchHold?.hold(waitingOn());
  });
  release();
  await vi.waitFor(() => expect(pending.get(id)?.held).toBeDefined());
  expect(answer).toBe('pending');
  expect(await source.reconcileRetirement(id, computer)).toEqual({ outcome: 'withdrawn' });
  noteTurnBoundary(sessionId);
  await vi.waitFor(() => expect(pending.has(id)).toBe(false));
  expect(record.store.get(id)?.status).toBe('cancelled');
  expect(h.inner.sendMessage).toHaveBeenCalledTimes(1);
  expect(h.answered).toEqual([]);
});
