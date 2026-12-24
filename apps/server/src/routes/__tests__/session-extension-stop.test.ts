import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { InterruptReceiptSchema, QueuedMessageSchema } from '@dorkos/shared/schemas';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import { initBoundary } from '../../lib/boundary.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  createRunFactsSink,
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../services/runs/index.js';
import { requestOf } from '../../services/runs/effects/handlers/start-turn.js';
import { StartPayloadSchema } from '../../services/runs/effects/start-payload.js';
import { ExtensionStartIntents } from '../../services/runs/extension-start/intents.js';
import { runsDomain } from '../../services/runs/run-capabilities.js';
import {
  extensionComputer,
  extensionHome,
  extensionStarter,
} from '../../services/runs/__tests__/extension-start-computer.fixture.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { holdRunStopper } from '../../services/session/turn-port/run-events.js';

const target = swappableServer();

it('keeps a composer Stop on the original offered start until its computer confirms', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'dorkos-extension-stop-route-'));
  const db = createTestDb();
  const desk = createTestDb();
  onTestFinished(async () => {
    uninstallRunRecord();
    setMessageQueueStore(undefined);
    vi.restoreAllMocks();
    desk.$client.close();
    db.$client.close();
    await rm(homeDir, { recursive: true, force: true });
  });
  initConfigManager(homeDir);
  await initBoundary(homeDir);
  let currentSource: ExtensionStartIntents;
  installRunRecord(db, {
    epoch: '01BOOTEPOCHSTOPCOMPOSER000',
    ownerHolds: () => true,
    computer: () => local.face,
    extensionStarts: () => currentSource,
  });
  const record = getRunRecord()!;
  const home = extensionHome(db, desk, record);
  const { source } = home;
  currentSource = source;
  const local = extensionComputer(desk, home.destination, home.place);
  const queue = new MessageQueueStore(db);
  setMessageQueueStore(queue);

  const runtime = new FakeAgentRuntime();
  runtimeRegistry.setDb(desk);
  runtime.getSessionCwd = vi.fn(() => homeDir);
  runtime.interruptQuery.mockResolvedValue({ outcome: 'acked', runtime: runtime.type });
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime);
  // A chat's own read (`sessions.get`) is on the mount too (DOR-4978).
  const capabilities = composeRegistry([turnControlDomain, chatWindowDomain, runsDomain], {
    logger: noopLogger,
  });
  const server = target.mount(composedListener(new MainRequestAdmission(), { capabilities }));
  const start = extensionStarter(db, record, homeDir, 'opencode');
  const original = await start('sample');
  const intent = source.get(original.id)!;
  expect(source.offer(intent)).toBe('offered');
  local.setPlace(undefined);
  const successor = record.store.create({
    chatKey: original.sessionId,
    status: 'queued',
    openedBy: 'recovery',
    origin: original.origin,
    continues: original,
  });
  const draft = queue.enqueue({
    sessionId: original.sessionId,
    content: 'Keep these words.',
    clientId: 'sample-window',
  });
  const stop = (id: string) => request(server).post(`/api/sessions/${id}/interrupt`);
  const runs = (id = original.sessionId) => request(server).get(`/api/sessions/${id}/runs`);
  const read = (id = original.sessionId) => request(server).get(`/api/sessions/${id}`);
  const exactStop = (runId: string, id = original.sessionId) =>
    stop(id).send({ expectedRunId: runId });

  const missing = await read(randomUUID());
  expect(missing.status).toBe(404);
  expect((await read().set('X-DorkOS-Agent', 'unidentified')).body).toEqual(missing.body);
  const opening = await read();
  expect(opening.status).toBe(409);
  expect(opening.body).toMatchObject({
    code: 'session_start_pending',
    startState: 'starting',
    runId: original.id,
    startTitle: 'Hello',
  });
  // On the mount (DOR-4978) the refusal repeats its title as its detail, as every mount refusal does.
  expect(Object.keys(opening.body).sort()).toEqual(
    ['type', 'title', 'detail', 'status', 'code', 'startState', 'runId', 'startTitle'].sort()
  );
  currentSource = new ExtensionStartIntents(db, record, '01ARZ3NDEKTSV4RRFFQ69G5FAW');
  expect((await read()).body).toEqual(missing.body);
  currentSource = source;

  runtime.getSession.mockResolvedValueOnce({
    id: original.sessionId,
    title: 'Native chat',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    permissionMode: 'default',
    runtime: runtime.type,
  });
  const native = await read();
  expect(native.status).toBe(200);
  expect(native.body).toMatchObject({
    id: original.sessionId,
    title: 'Native chat',
    runtime: runtime.type,
  });
  expect(native.body).not.toHaveProperty('startState');

  const wrong = await exactStop(original.id, randomUUID());
  expect(wrong.status).toBe(409);
  expect(wrong.body.code).toBe('session_start_changed');
  const watchedStop = await exactStop(original.id);
  expect(watchedStop.status).toBe(200);
  expect(watchedStop.body).toEqual({
    receipt: { outcome: 'unconfirmed', runtime: 'unknown' },
    pendingConfirmation: true,
    cancelledQueued: [],
  });
  expect(queue.list(original.sessionId)).toContainEqual(expect.objectContaining({ id: draft.id }));
  expect((await read()).body).toMatchObject({ startState: 'stopping', runId: original.id });

  const response = await stop(original.sessionId);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    receipt: { outcome: 'unconfirmed', runtime: 'unknown' },
    pendingConfirmation: true,
    cancelledQueued: [expect.objectContaining({ id: draft.id, content: 'Keep these words.' })],
  });
  const previousEnvelope = z.object({
    receipt: InterruptReceiptSchema,
    cancelledQueued: z.array(QueuedMessageSchema),
  });
  expect(previousEnvelope.parse(response.body)).toEqual({
    receipt: response.body.receipt,
    cancelledQueued: response.body.cancelledQueued,
  });
  expect(source.get(original.id)).toMatchObject({ state: 'retiring', retirementReason: 'stopped' });
  expect(await source.reconcileRetirement(original.id, local.computer)).toEqual({
    outcome: 'pending',
  });
  const pending = await runs();
  expect(pending.status).toBe(200);
  expect(pending.body.runs).toEqual([
    expect.objectContaining({
      id: original.id,
      status: 'queued',
      notice: 'extension_stop_pending',
    }),
    expect.objectContaining({ id: successor.id, status: 'queued', notice: null }),
  ]);
  expect((await stop(original.sessionId)).body).toEqual({ ...response.body, cancelledQueued: [] });
  expect(runtime.interruptQuery).not.toHaveBeenCalled();
  expect(record.store.get(successor.id)).toEqual(successor);

  local.setPlace(home.place);
  expect(await source.reconcileRetirement(original.id, local.computer)).toEqual({
    outcome: 'revoked',
  });
  expect(record.store.get(original.id)?.status).toBe('cancelled');
  expect((await read()).body).toEqual(missing.body);
  expect((await runs()).body.runs).toEqual([
    expect.objectContaining({ id: successor.id, status: 'queued', notice: null }),
  ]);
  expect(record.store.get(successor.id)).toEqual(successor);
  expect(local.dispatched).toEqual([]);

  const liveSuccessor = record.store.create({
    chatKey: original.sessionId,
    status: 'running',
    openedBy: 'runtime',
    origin: { kind: 'interactive' },
    runtime: runtime.type,
    runtimeTurnRef: 1,
  });
  const newer = queue.enqueue({
    sessionId: original.sessionId,
    content: 'Keep the newer draft.',
    clientId: 'sample-window',
  });
  const stale = await exactStop(original.id);
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe('session_start_changed');
  expect(record.store.get(liveSuccessor.id)).toEqual(liveSuccessor);
  expect(queue.list(original.sessionId)).toContainEqual(expect.objectContaining({ id: newer.id }));
  expect(runtime.interruptQuery).not.toHaveBeenCalled();

  const ordinary = randomUUID();
  const stopped = await stop(ordinary);
  expect(stopped.status).toBe(200);
  expect(stopped.body).toEqual({
    receipt: { outcome: 'acked', runtime: runtime.type },
    cancelledQueued: [],
  });
  expect(runtime.interruptQuery).toHaveBeenCalledExactlyOnceWith(ordinary);

  async function started(extension: string) {
    const run = await start(extension);
    const payload = StartPayloadSchema.parse(record.effects.openStartOf(run.id)!.payload);
    const sent = await source.handOver(
      requestOf(run, run.origin!, record.port.wordsOf(run)!, payload, { go: true }),
      local.computer
    );
    if (!('start' in sent) || sent.outcome !== 'consumed')
      throw new Error('Expected a saved start');
    expect(record.store.transaction(() => source.acknowledge(sent.start, 'consumed'))).toBe(
      'consumed'
    );
    const facts = createRunFactsSink(record.store);
    facts.dispatcher.launchBegins(run.id);
    facts.report({
      kind: 'started',
      runId: run.id,
      sessionId: run.sessionId,
      openedBy: 'caller',
      runtime: 'opencode',
      runtimeTurnRef: 1,
    });
    expect(record.store.get(run.id)?.status).toBe('started');
    return run;
  }

  const acknowledged = await started('sample-acknowledged');
  expect((await stop(acknowledged.sessionId)).body.pendingConfirmation).toBe(true);
  expect(await source.reconcileRetirement(acknowledged.id, local.computer)).toMatchObject({
    outcome: 'consumed',
    stop: { runId: acknowledged.id },
  });
  const confirm = vi.fn(async () => ({ outcome: 'acked' as const, runtime: 'opencode' }));
  const askComputer = vi.spyOn(local.computer, 'stop');
  onTestFinished(holdRunStopper(acknowledged.id, confirm));
  expect(await source.deliverStop(acknowledged.id, local.computer)).toBe(true);
  expect(record.store.get(acknowledged.id)?.status).toBe('started');
  expect((await read(acknowledged.sessionId)).body).toMatchObject({
    startState: 'stopped',
    runId: acknowledged.id,
  });
  expect((await exactStop(acknowledged.id, acknowledged.sessionId)).body).toEqual({
    receipt: { outcome: 'acked', runtime: 'opencode' },
    cancelledQueued: [],
  });
  expect((await stop(acknowledged.sessionId)).body).toEqual({
    receipt: { outcome: 'acked', runtime: 'opencode' },
    cancelledQueued: [],
  });
  expect((await runs(acknowledged.sessionId)).body.runs).toEqual([
    expect.objectContaining({ id: acknowledged.id, notice: null }),
  ]);
  expect(confirm).toHaveBeenCalledOnce();
  expect(askComputer).toHaveBeenCalledOnce();
  expect(runtime.interruptQuery).toHaveBeenCalledOnce();

  const earlier = await started('sample-earlier');
  expect((await stop(earlier.sessionId)).body.pendingConfirmation).toBe(true);
  expect(await source.reconcileRetirement(earlier.id, local.computer)).toMatchObject({
    outcome: 'consumed',
    stop: { runId: earlier.id },
  });
  const stopBeforeSuccessor = source.get(earlier.id);
  record.store.endTurn(record.store.get(earlier.id)!, 'completed');
  const canonicalChat = randomUUID();
  record.store.rekeyChat(earlier.sessionId, canonicalChat);
  const running = record.store.create({
    chatKey: canonicalChat,
    status: 'running',
    openedBy: 'runtime',
    origin: { kind: 'interactive' },
    runtime: runtime.type,
    runtimeTurnRef: 2,
  });
  expect((await runs(canonicalChat)).body.runs).toEqual([
    expect.objectContaining({ id: earlier.id, status: 'ended', notice: 'extension_stop_pending' }),
    expect.objectContaining({ id: running.id, status: 'running', notice: null }),
  ]);
  expect((await stop(canonicalChat)).body).toEqual({
    receipt: { outcome: 'acked', runtime: runtime.type },
    cancelledQueued: [],
  });
  expect(source.get(earlier.id)).toEqual(stopBeforeSuccessor);
  expect(runtime.interruptQuery).toHaveBeenCalledTimes(2);
  expect(runtime.interruptQuery).toHaveBeenLastCalledWith(canonicalChat);
});
