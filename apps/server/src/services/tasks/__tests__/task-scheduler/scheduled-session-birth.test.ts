import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDb, eq, runMigrations, sessionBirthAllocations, sessionMetadata } from '@dorkos/db';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { RelayCore } from '@dorkos/relay';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { sweepInterruptedRuns } from '../../crash-recovery.js';
import { dispatchRunViaRelay } from '../../relay-dispatch.js';
import { RunAccounting } from '../../run-accounting.js';
import { resolveRunSession } from '../../session/sticky-session.js';
import { TaskStore } from '../../task-store.js';
import { freshHarness, taskInput } from './task-scheduler.fixtures.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

it('publishes a fresh scheduled Relay chat only after binding, and resumes it without another birth', async () => {
  const { db, store } = await freshHarness();
  const task = store.createTask(taskInput({ name: 'Daily notes', sticky: true }));
  const relay = { publish: vi.fn<RelayCore['publish']>() };
  const runs = new RunAccounting(store);
  const runtime = 'codex';
  async function dispatch(resume: boolean) {
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime });
    relay.publish.mockImplementationOnce(async (_, payload) => {
      const sessionId = store.getRun(run.id)?.sessionId;
      expect(sessionId).toBeTruthy();
      expect(payload).toMatchObject({ sessionId, runtime, resumeSession: resume });
      expect(db.select().from(sessionMetadata).all()).toMatchObject([
        {
          sessionId,
          runtime,
          launchOrigin: 'schedule',
          modelLaunchState: resume ? 'established-v1' : 'pending-v1',
          ...(resume ? { model: 'chosen-model' } : {}),
        },
      ]);
      expect(db.select().from(sessionBirthAllocations).all()).toEqual([]);
      store.updateRun(run.id, { status: 'completed' });
      return { messageId: run.id, deliveredTo: 1 };
    });
    await dispatchRunViaRelay(
      {
        store,
        relay,
        runs,
        resolveCwd: async () => '/tmp',
        onSession: (sessionId, persist = true) => {
          if (persist) store.updateRun(run.id, { sessionId });
        },
      },
      task,
      run,
      { runtimeType: runtime, capabilities: undefined, settings: {} },
      resolveRunSession(store, task, { runtimeType: runtime })
    );
    expect(store.getRun(run.id)?.status).toBe('completed');
    return store.getRun(run.id)?.sessionId;
  }

  const first = await dispatch(false);
  if (!first) throw new Error('The first scheduled run did not keep its chat.');
  db.update(sessionMetadata)
    .set({ modelLaunchState: 'established-v1', model: 'chosen-model' })
    .where(eq(sessionMetadata.sessionId, first))
    .run();
  expect(await dispatch(true)).toBe(first);
  expect(relay.publish).toHaveBeenCalledTimes(2);
});

it.each(['reservation', 'binding'] as const)(
  'does not publish a refused Relay %s',
  async (step) => {
    const { db, store } = await freshHarness();
    const task = store.createTask(taskInput({ name: 'Daily notes' }));
    const run = store.createRun(task.id, 'scheduled');
    const runtime = 'codex';
    store.recordRunExecution(run.id, { runtime: step === 'reservation' ? 'doe' : runtime });
    const runs = new RunAccounting(store);
    const relay = {
      publish: vi
        .fn<RelayCore['publish']>()
        .mockResolvedValue({ messageId: run.id, deliveredTo: 1 }),
    };
    await dispatchRunViaRelay(
      {
        store,
        relay,
        runs,
        resolveCwd: async () => '/tmp',
        onSession: () => store.updateRun(run.id, { status: 'cancelled' }),
      },
      task,
      run,
      { runtimeType: runtime, capabilities: undefined, settings: {} },
      resolveRunSession(store, task, { runtimeType: runtime })
    );
    expect(relay.publish).not.toHaveBeenCalled();
    const row = store.getRun(run.id);
    expect(row?.status).toBe(step === 'reservation' ? 'failed' : 'cancelled');
    expect(runs.heldRunIds().has(run.id)).toBe(false);
    expect(db.select().from(sessionMetadata).all()).toEqual([]);
    if (step === 'reservation') expect(row?.sessionId).toBeNull();
    expect(db.select().from(sessionBirthAllocations).all()).toMatchObject(
      step === 'reservation' ? [] : [{ sessionId: row?.sessionId }]
    );
  }
);

it('reopens a pending scheduled chat and transfers birth only for the exact live run', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'scheduled-birth-'));
  const filename = path.join(directory, 'tasks.db');
  let db = createDb(filename);
  onTestFinished(async () => {
    if (db.$client.open) db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  runMigrations(db);
  let store = new TaskStore(db);
  const task = store.createTask(taskInput({ name: 'Daily notes', sticky: true }));
  const runtime = 'codex';
  const run = store.createRun(task.id, 'scheduled');
  store.recordRunExecution(run.id, { runtime, model: 'saved-model' });
  const sessionId = randomUUID();
  const birth = store.runSessions.reserveFreshSession(run.id, task.id, runtime, sessionId);
  expect(store.getRun(run.id)).toMatchObject({ sessionId, resolvedModel: 'saved-model' });
  expect(db.select().from(sessionMetadata).all()).toEqual([]);
  expect(db.select().from(sessionBirthAllocations).all()).toMatchObject([
    {
      sessionId,
      createdAt: birth.allocationCreatedAt,
      internalSource: { kind: 'task-run', runId: run.id, mintedSessionId: sessionId },
    },
  ]);

  db.$client.close();
  db = createDb(filename);
  store = new TaskStore(db);
  runtimeRegistry.setDb(db);
  const bind = (source?: typeof birth) =>
    runtimeRegistry.persistSessionRuntime(
      sessionId,
      runtime,
      { kind: 'schedule' },
      undefined,
      source
    );
  await expect(bind()).rejects.toMatchObject({ reason: 'context' });
  await expect(bind({ ...birth, runId: 'another-run' })).rejects.toMatchObject({
    reason: 'source',
  });
  store.recordRunExecution(run.id, { runtime: 'doe' });
  await expect(bind(birth)).rejects.toMatchObject({ reason: 'source' });
  store.recordRunExecution(run.id, { runtime, model: 'saved-model' });
  expect(db.select().from(sessionMetadata).all()).toEqual([]);
  await expect(bind(birth)).resolves.toBe(true);
  const created = db
    .select()
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, sessionId))
    .get();
  expect(created).toMatchObject({
    runtime,
    launchOrigin: 'schedule',
    modelLaunchState: 'pending-v1',
  });
  expect(db.select().from(sessionBirthAllocations).all()).toEqual([]);

  await expect(bind(birth)).rejects.toMatchObject({ reason: 'context' });
  expect(() =>
    store.runSessions.reserveFreshSession(run.id, task.id, runtime, randomUUID())
  ).toThrow();
  expect(store.getRun(run.id)?.sessionId).toBe(sessionId);
  expect(db.select().from(sessionMetadata).all()).toEqual([created]);

  const interrupted = store.createRun(task.id, 'scheduled');
  store.recordRunExecution(interrupted.id, { runtime });
  const interruptedId = randomUUID();
  const interruptedBirth = store.runSessions.reserveFreshSession(
    interrupted.id,
    task.id,
    runtime,
    interruptedId
  );
  db.$client.close();
  db = createDb(filename);
  store = new TaskStore(db);
  runtimeRegistry.setDb(db);

  expect(sweepInterruptedRuns(store, null)).toEqual({ swept: 2, left: 0 });
  await expect(
    runtimeRegistry.persistSessionRuntime(
      interruptedId,
      runtime,
      { kind: 'schedule' },
      undefined,
      interruptedBirth
    )
  ).rejects.toMatchObject({ reason: 'source' });
  const next = resolveRunSession(store, task, { runtimeType: runtime });
  expect(next.hasStarted).toBe(false);
  expect(next.sessionId).not.toBe(interruptedId);
  expect(db.select().from(sessionMetadata).all()).toEqual([created]);
  expect(db.select().from(sessionBirthAllocations).all()).toMatchObject([
    { sessionId: interruptedId },
  ]);
});
