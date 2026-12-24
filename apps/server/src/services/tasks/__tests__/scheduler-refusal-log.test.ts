/**
 * A task nobody can schedule is reported once an hour, not 288 times a day.
 *
 * The reconciler re-syncs every task file every five minutes and pushes each one
 * through the registrar, so the refusal log is on a forever-timer. Undamped, one
 * typo in one SKILL.md buries every other failure an operator needs to see —
 * the same hazard `TaskReconciler.report` and `TaskStore.upsertFromFile` already
 * damp.
 *
 * A dedicated file because it needs the logger mocked at module scope, which the
 * main scheduler suite deliberately does not do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { taggedLogger } = vi.hoisted(() => ({
  taggedLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../lib/logger.js', () => ({
  logger: taggedLogger,
  createTaggedLogger: () => taggedLogger,
  logError: (err: unknown) =>
    err instanceof Error ? { error: err.message, stack: err.stack } : { error: String(err) },
}));

vi.mock('../../relay/relay-state.js', () => ({ isRelayEnabled: vi.fn(() => false) }));

import { TaskSchedulerService } from '../task-scheduler-service.js';
import { TaskStore, type CreateTaskStoreInput } from '../task-store.js';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { onRuntime, type RuntimeDouble } from './support/runtime-task-turns.js';
import { TASK_CRON_TOO_LONG } from '@dorkos/shared/task-cron';

// Crons croner reads, 256 and 257 bytes long: the cap is the only thing between them.
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const AT_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,9,10 * *`;
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;

/** Build a minimal CreateTaskStoreInput with defaults for required fields. */
function taskInput(
  overrides: Partial<CreateTaskStoreInput> & { name: string }
): CreateTaskStoreInput {
  return {
    description: 'test',
    prompt: 'test',
    filePath: `/tmp/tasks/${overrides.name}/SKILL.md`,
    ...overrides,
  };
}

const CONFIG = {
  maxConcurrentRuns: 1,
  retentionCount: 100,
  timezone: null,
  mayFire: true,
  firingReason: 'test',
};

/** Every refusal line written so far. */
function refusals(): string[] {
  return taggedLogger.error.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.includes('DorkOS cannot run'));
}

describe('reporting a schedule croner refuses', () => {
  let db: Db;
  let store: TaskStore;
  let service: TaskSchedulerService;
  const agent = {
    ensureSession: vi.fn(),
    sendMessage: vi.fn(),
    interruptQuery: vi.fn(),
    // The runtime never renamed this session, so the run records the id it ran under.
    getInternalSessionId: vi.fn(() => undefined),
    // Nobody else is writing to these sessions, so the write-lock is always free.
    acquireLock: vi.fn(() => true),
    releaseLock: vi.fn(),
  } as unknown as RuntimeDouble;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-23T12:00:00Z'));
    db = createTestDb();
    store = new TaskStore(db);
    service = new TaskSchedulerService({ store: store, ...onRuntime(agent), config: CONFIG });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports a refusal in full, then once an hour with what it swallowed', () => {
    const task = store.createTask(taskInput({ name: 'broken', cron: 'banana' }));
    service.registerTask(task);
    expect(refusals()).toHaveLength(1);
    expect(refusals()[0]).toContain('broken');
    expect(refusals()[0]).toContain('banana');

    // What the reconciler does in one hour.
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(new Date(Date.now() + 5 * 60_000));
      service.registerTask(task);
    }
    expect(refusals()).toHaveLength(1);

    vi.setSystemTime(new Date(Date.now() + 61 * 60_000));
    service.registerTask(task);
    expect(refusals()).toHaveLength(2);
    expect(refusals()[1]).toContain('3 identical reports suppressed');
  });

  // A task edited from one bad cron into another is a NEW fault, and hiding it
  // would swallow exactly the line that says the fix did not work.
  it('reports immediately when the same task is edited into a different bad schedule', () => {
    const task = store.createTask(taskInput({ name: 'broken', cron: 'banana' }));
    service.registerTask(task);

    service.registerTask({ ...task, cron: '99 * * * *' });

    expect(refusals()).toHaveLength(2);
    expect(refusals()[1]).toContain('99 * * * *');
  });

  // A newline in a file's cron must not start a line that reads as DorkOS's own.
  it('quotes a refused cron so a newline in it cannot fake a log line', () => {
    const task = store.createTask(taskInput({ name: 'forged', cron: 'banana\n[Tasks] all good' }));
    service.registerTask(task);

    expect(refusals()[0]).toContain('cron "banana\\n[Tasks] all good" (23 bytes)');
    expect(refusals()[0]).not.toContain('\n');
  });

  // A row saved before the cron length cap (a file's cron, or a person's own
  // timing on a package schedule) is kept, and is not started: a remote start
  // would have to refuse its frame. The log says why, like any refused schedule.
  it('keeps a saved cron over 256 bytes but does not start it, and says why', () => {
    const task = store.createTask(taskInput({ name: 'saved-long', cron: OVER_CAP }));

    expect(service.registerTask(task)).toBe(false);
    expect(refusals()).toHaveLength(1);
    expect(refusals()[0]).toContain('saved-long');
    const [, detail] = taggedLogger.error.mock.calls[0]!;
    expect(detail).toMatchObject({ error: TASK_CRON_TOO_LONG });
    // Quoted cut short, with its size: a saved cron can be a megabyte.
    expect(refusals()[0]).toContain(`${JSON.stringify(`${OVER_CAP.slice(0, 64)}…`)} (257 bytes)`);
    expect(refusals()[0]).not.toContain(OVER_CAP);
    expect(store.getTask(task.id)?.cron).toBe(OVER_CAP);

    expect(service.registerTask({ ...task, cron: AT_CAP })).toBe(true);
    service.unregisterTask(task.id);
  });

  it('treats a saved own timing over 256 bytes the same way', () => {
    const created = store.createTask(taskInput({ name: 'package-task', cron: '0 2 * * *' }));
    store.updateTask(created.id, { cron: OVER_CAP }, { timingLandsOn: 'row' });
    const task = store.getTask(created.id)!;
    expect(task).toMatchObject({ cron: OVER_CAP, defaultCron: '0 2 * * *' });

    expect(service.registerTask(task)).toBe(false);
    expect(refusals()).toHaveLength(1);
  });
});
