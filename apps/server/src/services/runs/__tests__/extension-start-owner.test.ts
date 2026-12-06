import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { MessageQueueStore } from '../../session/message-queue-store.js';
import { createRunFactsSink, createRunRecord, type RunRecord } from '../index.js';
import { ExtensionStartIntents } from '../extension-start/intents.js';
import {
  extensionComputer,
  extensionHome,
  extensionStarter,
} from './extension-start-computer.fixture.js';

function fixture() {
  const db = createTestDb();
  const desk = createTestDb();
  onTestFinished(() => {
    desk.$client.close();
    db.$client.close();
  });
  let now = Date.now();
  // Fresh run owners and readers over the same two SQLite stores. No in-memory
  // held words or dispatcher plans pass from one boot to the next.
  function boot(identity: 'original' | 'unconfigured' | 'missing' | 'changed') {
    const computer = vi.fn(() => local.face);
    const record: RunRecord = createRunRecord(db, {
      epoch: randomUUID(),
      now: () => now,
      computer,
      ...(identity === 'unconfigured' ? {} : { extensionStarts: () => source }),
    });
    const home = extensionHome(db, desk, record);
    const space = identity === 'changed' ? '01ARZ3NDEKTSV4RRFFQ69G5FAW' : undefined;
    const source =
      identity === 'original'
        ? home.source
        : new ExtensionStartIntents(db, record, space, home.computers);
    const local = extensionComputer(desk, home.destination, home.place);
    const start = extensionStarter(db, record, '/repos/sample', 'opencode');
    return { record, source, local, computer, start };
  }

  return {
    boot,
    desk,
    advance: (time: number) => {
      now = time;
    },
  };
}

it('keeps an existing start pending across boots without its original space', async () => {
  const { boot, advance } = fixture();
  const old = boot('unconfigured');
  const legacy = await old.start('legacy');
  const first = boot('original');
  expect(first.source.get(legacy.id)).toBeUndefined();
  const live = await first.start('sample');
  const orphan = await first.start('another');
  for (const run of [live, orphan]) first.source.offer(first.source.get(run.id)!);
  for (const run of [legacy, orphan]) first.record.effects.endStartOf(run.id, 'done');

  for (const identity of ['unconfigured', 'missing', 'changed'] as const) {
    const { record, computer } = boot(identity);
    expect(record.store.intents?.().get(live.id)).toBeUndefined();
    record.recovery.recoverAtBoot();
    expect(record.store.get(legacy.id)?.status).toBe('cancelled');
    expect(record.store.get(orphan.id)?.status).toBe('queued');
    expect(record.starts.cancel(live.id, 'stopped')).toBe(false);
    createRunFactsSink(record.store).dispatcher.cancel(live.id, 'cancelled');
    expect(record.port.withdraw(live.id, 'removed')).toBe(false);
    expect(await record.port.stop(live.id)).toBeUndefined();
    advance(record.effects.openStartOf(live.id)!.availableAt);
    await record.worker.runOnce();
    expect(record.effects.openStartOf(live.id)?.state).toBe('pending');
    expect(computer).not.toHaveBeenCalled();
    expect(record.store.get(live.id)?.status).toBe('queued');
  }

  const restored = boot('original');
  expect(restored.source.get(live.id)?.state).toBe('offered');
  expect(restored.source.get(orphan.id)?.state).toBe('offered');
  restored.record.recovery.recoverAtBoot();
  expect(restored.source.get(orphan.id)?.state).toBe('retiring');
  advance(restored.record.effects.openStartOf(live.id)!.availableAt);
  await restored.record.worker.runOnce();
  expect(restored.source.get(live.id)?.state).toBe('consumed');
  expect(restored.local.dispatched).toEqual([live.sessionId]);
});

it('withdraws unsent work locally and waits for the original computer after an offer', async () => {
  const { boot } = fixture();
  const { source, record, local, start, computer } = boot('original');
  const unsent = await start('unsent');
  const offered = await start('offered');
  const original = source.get(offered.id)!;
  source.offer(original);
  computer.mockClear();
  local.setPlace({ ...original, computerId: 'another-computer' });
  expect(record.port.withdraw(unsent.id, 'removed')).toBe(true);
  expect(source.get(unsent.id)?.state).toBe('revoked');
  expect(record.port.withdraw(offered.id, 'removed')).toBe(false);
  createRunFactsSink(record.store).dispatcher.cancel(offered.id, 'cancelled');
  expect(await record.port.stop(offered.id)).toBeUndefined();
  expect(computer).not.toHaveBeenCalled();
  expect(source.get(offered.id)).toMatchObject({ state: 'retiring', retirementReason: 'removed' });
  expect(record.store.get(offered.id)?.status).toBe('queued');
  expect(await source.reconcileRetirement(offered.id, local.computer)).toEqual({
    outcome: 'pending',
  });
  local.setPlace(original);
  expect(await source.reconcileRetirement(offered.id, local.computer)).toEqual({
    outcome: 'revoked',
  });
  expect(record.store.get(offered.id)).toMatchObject({
    status: 'cancelled',
    endingDetail: { cancelledBecause: 'removed' },
  });
  expect(local.dispatched).toEqual([]);
});

it('retains a queued row and its pending decision even when the exact birth is revoked', async () => {
  const { boot, desk } = fixture();
  const { source, record, local, start, computer } = boot('original');
  const run = await start('sample');
  source.offer(source.get(run.id)!);
  const queue = new MessageQueueStore(desk);
  const row = queue.enqueue({
    id: run.id,
    sessionId: run.sessionId,
    clientId: 'sample',
    content: 'Say hello.',
  });
  const dispatcher = createRunFactsSink(record.store).dispatcher;
  expect(dispatcher.queueRowTaken(run.id, row.id)).toBe(true);
  computer.mockClear();
  dispatcher.cancel(run.id, 'removed');
  expect(record.port.withdraw(run.id, 'stopped')).toBe(false);
  expect(computer).not.toHaveBeenCalled();
  expect(source.get(run.id)).toMatchObject({ state: 'retiring', retirementReason: 'removed' });
  expect(await source.reconcileRetirement(run.id, local.computer)).toEqual({ outcome: 'pending' });
  expect(record.store.get(run.id)).toMatchObject({ status: 'queued', queueMessageId: run.id });
  expect(queue.get(row.id)).toEqual(row);
});

it('asks Stop for the exact consumed run only after its original destination answers', async () => {
  const { boot } = fixture();
  const { source, record, local, start, computer } = boot('original');
  const run = await start('sample');
  const original = source.get(run.id)!;
  await record.worker.runOnce();
  expect(source.get(run.id)?.state).toBe('consumed');
  createRunFactsSink(record.store).report({
    kind: 'started',
    runId: run.id,
    sessionId: run.sessionId,
    openedBy: 'caller',
    runtime: 'opencode',
    runtimeTurnRef: 1,
  });
  local.setPlace();
  computer.mockClear();
  expect(await record.port.stop(run.id, 'dork:agent:first')).toBeUndefined();
  expect(computer).not.toHaveBeenCalled();
  expect(source.get(run.id)).toMatchObject({ state: 'retiring', retirementReason: 'stopped' });
  expect(record.store.get(run.id)?.endingDetail.stopRequests).toBeUndefined();
  local.setPlace(original);
  const result = await source.reconcileRetirement(run.id, local.computer);
  expect(result.stop?.runId).toBe(run.id);
  await record.port.stop(run.id, 'dork:agent:second');
  expect(record.store.get(run.id)?.endingDetail.stopRequests).toMatchObject([
    { via: 'stop', by: 'dork:agent:first' },
  ]);
  expect(record.store.get(run.id)?.ending).toBeNull();
  expect(local.dispatched).toEqual([run.sessionId]);
});
