/**
 * W9 part 2 (DOR-5296, spec `space-computer-contract` §17.1 item 1): a task
 * stop, `DELETE /api/sessions/:id/tasks/:taskId`, goes through the turn port's
 * `stop(runId, by, backgroundWorkId)` to the run that registered the task, so
 * it reaches the computer that runs it (`turn.stop { runId, backgroundWorkId }`).
 * It stops that one item and leaves the turn alone.
 *
 * Driven through the real route on the real chain, over the real run record
 * and runtime registry; the runtime underneath is a double, and so is the
 * linked computer's face, which records what the home asked it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import { FakeAgentRuntime, mockInterruptReceipt } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { composedListener, withTurnControls } from '../../http/__tests__/composed-listener.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import type { ComputerTurnPort } from '../../services/session/turn-port/index.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { createRunBackgroundWork } from '../../services/runs/run-background-work.js';
import type { TurnRun } from '../../services/runs/run-store.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';

const server = listeningServer(composedListener(new MainRequestAdmission(), withTurnControls()));

let root: string;
let db: Db;
let inner: FakeAgentRuntime;
let sessionId: string;
/** The face the run record hands its runs to, as each case builds it. */
let face: ComputerTurnPort;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'task-stop-'));
  // The chain's host guard reads the config, as boot wires it.
  initConfigManager(join(root, 'dork'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  db = createTestDb();
  inner = new FakeAgentRuntime('task-stop-demo');
  inner.getInternalSessionId.mockReturnValue(undefined);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(inner);
  runtimeRegistry.setDefault(inner.type);
  sessionId = crypto.randomUUID();
  initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space'] as const)));
  installRunRecord(db, {
    epoch: '01BOOTEPOCHTASKSTOPROUTE00',
    computer: () => face,
    ownerHolds: () => true,
  });
});

afterEach(() => {
  uninstallRunRecord();
  resetSessionVisibility();
  vi.restoreAllMocks();
});

/** A run of a chat (this case's, by default) whose turn started background task `task-1`. */
function runWithTask(chatKey: string = sessionId): TurnRun {
  const runs = getRunRecord()!.store;
  let run = runs.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  run = runs.move(run, 'starting', runs.lease());
  run = runs.move(run, 'started', { runtime: inner.type, runtimeTurnRef: 1 });
  run = runs.move(run, 'running');
  const registered = createRunBackgroundWork(db, runs).register({
    kind: 'background_work_registered',
    actor: { kind: 'runtime', runtime: inner.type },
    at: Date.now(),
    runId: run.id,
    backgroundWorkId: 'task-1',
    workKind: 'agent',
    label: 'Check the release notes',
    startedAt: Date.now(),
  });
  expect(registered).toBe(true);
  return run;
}

/** The face of the computer the chat is linked to: it records each stop it is sent. */
function linkedComputer(): ComputerTurnPort & { stop: ReturnType<typeof vi.fn> } {
  const mac = createComputerTurnPort({
    meshCore: () => undefined,
    roomSessionPlace: () => undefined,
  });
  return { ...mac, stop: vi.fn(async () => mockInterruptReceipt('acked', { runtime: 'remote' })) };
}

describe('a task stop sent to the route', () => {
  it('reaches a linked computer as a stop of that one item of its run', async () => {
    const linked = linkedComputer();
    face = linked;
    const run = runWithTask();

    const res = await request(server).delete(`/api/sessions/${sessionId}/tasks/task-1`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      receipt: { outcome: 'acked', runtime: 'remote' },
      taskId: 'task-1',
    });
    expect(linked.stop).toHaveBeenCalledExactlyOnceWith(run.id, 'task-1');
    // Nothing here asked a runtime, and the turn is left alone: no stop is written on it.
    expect(inner.stopTask).not.toHaveBeenCalled();
    expect(getRunRecord()!.store.get(run.id)).toMatchObject({ status: 'running' });
    expect(getRunRecord()!.store.get(run.id)?.endingDetail.stopRequests).toBeUndefined();
  });

  it('stops the task at its runtime on this Mac after its turn ended', async () => {
    face = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
      runtimeOf: (id) => runtimeRegistry.resolveForSession(id),
      chatOfRun: (runId) => getRunRecord()?.port.get(runId)?.sessionId,
    });
    const asked = vi.spyOn(face, 'stop');
    const run = runWithTask();
    getRunRecord()!.store.move(getRunRecord()!.store.get(run.id)!, 'ended');
    inner.stopTask.mockResolvedValue(mockInterruptReceipt('acked', { runtime: inner.type }));

    const res = await request(server).delete(`/api/sessions/${sessionId}/tasks/task-1`);

    expect(res.status).toBe(200);
    // Through the face, for that run's one item: never the runtime asked around the port.
    expect(asked).toHaveBeenCalledExactlyOnceWith(run.id, 'task-1');
    expect(inner.stopTask).toHaveBeenCalledExactlyOnceWith(sessionId, 'task-1');
    expect(inner.interruptQuery).not.toHaveBeenCalled();
  });

  it('from one chat never reaches another chat’s run that registered the same task id', async () => {
    const linked = linkedComputer();
    face = linked;
    const elsewhere = runWithTask(crypto.randomUUID());

    await request(server).delete(`/api/sessions/${sessionId}/tasks/task-1`);

    // The other chat's run is not this chat's: its computer is not asked, and its turn is left alone.
    expect(linked.stop).not.toHaveBeenCalled();
    expect(getRunRecord()!.store.get(elsewhere.id)).toMatchObject({ status: 'running' });
    // This chat registered no such task, so its own runtime is asked, as before.
    expect(inner.stopTask).toHaveBeenCalledExactlyOnceWith(sessionId, 'task-1');
  });
});
