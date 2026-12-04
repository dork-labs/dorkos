import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDb, eq, runMigrations, sessionBirthAllocations, sessionMetadata } from '@dorkos/db';
import { expect, it, onTestFinished } from 'vitest';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { sweepInterruptedRuns } from '../../crash-recovery.js';
import { resolveRunSession } from '../../session/sticky-session.js';
import { TaskStore } from '../../task-store.js';
import { taskInput } from './task-scheduler.fixtures.js';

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
