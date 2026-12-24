/**
 * A schedule the scheduler cannot read must be refused at the door.
 *
 * `POST`/`PATCH` write a SKILL.md to disk BEFORE anything asks croner whether
 * the cron or the timezone means anything. Without a check in front of that
 * write, a typo lands a permanent file on disk whose row can never be
 * registered — and, until the boot containment that ships alongside this,
 * stopped the whole server from starting on the next restart.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTasksRoutes } from '../tasks.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { TaskStore, type CreateTaskStoreInput } from '../../services/tasks/task-store.js';
import { TaskRegistrar } from '../../services/tasks/task-registrar.js';
import type { TaskSchedulerService } from '../../services/tasks/task-scheduler-service.js';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { TASK_CRON_TOO_LONG } from '@dorkos/shared/task-cron';

/**
 * The data directory this suite mounts its router on, and the prefix its
 * `fs.readFile` mock treats as "a file the route just wrote".
 *
 * One constant because the two MUST agree. The mock answers a path under this
 * prefix with empty content and every other path with ENOENT, and the update
 * route reads those as two different worlds — "a file that is there" versus
 * "a legacy row with no file" (DOR-1481). If the prefix and the `dorkHome`
 * argument ever drifted apart, fixtures would quietly cross into the other
 * branch and the tests would still pass, for the wrong reason.
 *
 * `vi.hoisted` because the `vi.mock` factories below are hoisted above ordinary
 * module scope and could not otherwise see it.
 */
const DORK_HOME = vi.hoisted(() => '/tmp/dork-test');

vi.mock('../../lib/boundary.js', () => ({
  isWithinBoundary: vi.fn().mockResolvedValue(true),
}));

// Login off, so the caller is trusted and nothing parks — see the long note in
// `tasks.test.ts` for why the singleton has to be stood in for.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: (key: string) => (key === 'auth' ? { enabled: false } : undefined) },
}));

vi.mock('@dorkos/skills/writer', () => ({
  writeSkillFile: vi.fn().mockResolvedValue(`${DORK_HOME}/tasks/test/SKILL.md`),
  deleteSkillDir: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@dorkos/skills/parser', () => ({
  parseSkillFile: vi.fn().mockReturnValue({ ok: false, errors: ['mocked'] }),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    default: {
      ...(actual.default as Record<string, unknown>),
      access: vi.fn().mockRejectedValue(new Error('ENOENT')),
      // A path the POST path just "wrote" reads back empty; every other path is
      // a row fixture with no file behind it, and the honest answer for those is
      // ENOENT. The update route now tells that apart from a file it cannot read
      // or parse, and only ENOENT means "legacy DB-only task, edit the row alone"
      // (DOR-1481) — so a blanket empty read would make every fixture here look
      // like a file whose contents are unparseable garbage.
      readFile: vi.fn().mockImplementation(async (p: string) => {
        if (typeof p === 'string' && p.startsWith(`${DORK_HOME}/`)) return '';
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), {
          code: 'ENOENT',
        });
      }),
    },
  };
});

import { writeSkillFile } from '@dorkos/skills/writer';

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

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

function createMockScheduler(): TaskSchedulerService {
  return {
    registerTask: vi.fn().mockReturnValue(true),
    unregisterTask: vi.fn(),
    isStarted: true,
    triggerManualRun: vi.fn().mockResolvedValue(null),
    cancelRun: vi.fn().mockResolvedValue({ state: 'not_found' }),
    getNextRun: vi.fn().mockReturnValue(null),
    previewNextRuns: vi.fn().mockReturnValue([]),
    getActiveRunCount: vi.fn().mockReturnValue(0),
    isRegistered: vi.fn().mockReturnValue(false),
  } as unknown as TaskSchedulerService;
}

// Crons croner reads, 256 and 257 bytes long: the cap is the only thing between them.
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const AT_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,9,10 * *`;
const OVER_CAP = `${minutes} ${hours} 1,2,3,4,5,6,7,8,10,11 * *`;

/** The body `POST /api/tasks` needs, with the field under test overridden. */
function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'nightly sweep',
    description: 'Sweeps things nightly',
    prompt: 'Sweep the thing',
    cron: '0 2 * * *',
    target: 'global',
    ...overrides,
  };
}

describe('Tasks routes — a schedule nothing can read is refused at the door', () => {
  let store: TaskStore;
  let scheduler: ReturnType<typeof createMockScheduler>;
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
    store = new TaskStore(db);
    scheduler = createMockScheduler();

    fixtureTarget.mount(
      honoGroupListener({
        path: '/api/tasks',
        routes: createTasksRoutes({
          store,
          scheduler,
          registrar: new TaskRegistrar({ store, scheduler }),
          defaultTimezone: () => 'UTC',
          dorkHome: DORK_HOME,
        }),
      })
    );
  });

  afterEach(() => {
    store.close();
    vi.clearAllMocks();
  });

  describe('POST /api/tasks', () => {
    it('refuses a cron croner cannot parse — 400, and nothing is written', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: 'banana' }));

      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('banana');
      // The whole point of validating BEFORE the write: no file, no row.
      expect(writeSkillFile).not.toHaveBeenCalled();
      expect(store.getTasks()).toHaveLength(0);
    });

    it('refuses a timezone croner cannot resolve — 400, and nothing is written', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ timezone: 'Mars/Phobos' }));

      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('Mars/Phobos');
      expect(writeSkillFile).not.toHaveBeenCalled();
      expect(store.getTasks()).toHaveLength(0);
    });

    it('still accepts a schedule that reads', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: '0 3 * * *', timezone: 'Asia/Tokyo' }));

      expect(res.status).toBe(201);
      expect(writeSkillFile).toHaveBeenCalled();
    });

    // The exact expression `apps/e2e/fixtures/tasks-api.ts` exports as
    // `NEVER_FIRES_CRON`. It parses, schedules and displays, and can never run —
    // which is why the browser suite seeds its task fixtures with it: that leg
    // runs the real Claude Code runtime with firing enabled, so an ordinary cron
    // would eventually spawn a real, billed agent. Refusing this expression broke
    // those specs, and would have taken that safeguard with it.
    it('accepts a schedule that never comes round — the manual-only idiom', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: '0 0 31 2 *' }));

      expect(res.status).toBe(201);
      expect(writeSkillFile).toHaveBeenCalled();
      // The fixture throws unless the new schedule comes back `active`, because
      // the row has to draw a live toggle for the specs to click. Asserted here
      // so the whole contract those specs depend on is pinned in one place.
      expect(res.body.status).toBe('active');
      expect(res.body.cron).toBe('0 0 31 2 *');
    });

    it('accepts the February 30th twin too', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: '0 0 30 2 *' }));

      expect(res.status).toBe(201);
    });

    it('accepts a cron of exactly 256 bytes and refuses 257, writing nothing', async () => {
      const over = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: OVER_CAP }));
      expect(over.status).toBe(400);
      expect(over.body.detail).toContain(TASK_CRON_TOO_LONG);
      expect(writeSkillFile).not.toHaveBeenCalled();
      expect(store.getTasks()).toHaveLength(0);

      const at = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: AT_CAP }));
      expect(at.status).toBe(201);
      expect(at.body.cron).toBe(AT_CAP);
    });

    it('accepts an on-demand task, which has no cron to read', async () => {
      const res = await request(fixtureServer)
        .post('/api/tasks')
        .send(createBody({ cron: null }));

      expect(res.status).toBe(201);
    });
  });

  describe('PATCH /api/tasks/:id', () => {
    it('refuses a cron croner cannot parse — 400, and the row is untouched', async () => {
      const task = store.createTask(taskInput({ name: 'nightly', cron: '0 2 * * *' }));

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: '99 * * * *' });

      expect(res.status).toBe(400);
      expect(store.getTask(task.id)?.cron).toBe('0 2 * * *');
    });

    it('refuses a timezone croner cannot resolve — 400, and the row is untouched', async () => {
      const task = store.createTask(
        taskInput({ name: 'nightly', cron: '0 2 * * *', timezone: 'UTC' })
      );

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ timezone: 'Mars/Phobos' });

      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('Mars/Phobos');
      expect(store.getTask(task.id)?.timezone).toBe('UTC');
    });

    // The guard reads the MERGED schedule, so it has to be asked only when the
    // request touches one of its halves. A row that already holds an
    // unschedulable cron — hand-edited on disk, or written by a build that had
    // no check — must stay editable, or the one thing an operator would do about
    // it (pause it) is refused by the very state they are trying to escape.
    it('lets an unrelated edit through on a task whose stored cron is already bad', async () => {
      const task = store.createTask(taskInput({ name: 'legacy-broken', cron: 'banana' }));

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ enabled: false });

      expect(res.status).toBe(200);
      expect(store.getTask(task.id)?.enabled).toBe(false);
    });

    // …and the schedule itself is still fixable from that same state.
    it('accepts a repair to a cron that was already bad', async () => {
      const task = store.createTask(taskInput({ name: 'legacy-broken', cron: 'banana' }));

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: '0 2 * * *' });

      expect(res.status).toBe(200);
      expect(store.getTask(task.id)?.cron).toBe('0 2 * * *');
    });

    it('accepts a cron of exactly 256 bytes and refuses 257, leaving the row', async () => {
      const task = store.createTask(taskInput({ name: 'nightly', cron: '0 2 * * *' }));

      const over = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: OVER_CAP });
      expect(over.status).toBe(400);
      expect(over.body.detail).toContain(TASK_CRON_TOO_LONG);
      expect(store.getTask(task.id)?.cron).toBe('0 2 * * *');

      const at = await request(fixtureServer).patch(`/api/tasks/${task.id}`).send({ cron: AT_CAP });
      expect(at.status).toBe(200);
      expect(store.getTask(task.id)?.cron).toBe(AT_CAP);
    });

    // A row saved before the cap is kept, and stays editable like any other row
    // whose stored cron cannot run; changing its schedule is held to the cap.
    it('keeps a row saved with a longer cron editable and fixable', async () => {
      const task = store.createTask(taskInput({ name: 'saved-long', cron: OVER_CAP }));

      const pause = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ enabled: false });
      expect(pause.status).toBe(200);
      expect(store.getTask(task.id)?.cron).toBe(OVER_CAP);

      const retime = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ timezone: 'Asia/Tokyo' });
      expect(retime.status).toBe(400);
      expect(retime.body.detail).toBe(`${TASK_CRON_TOO_LONG}.`);

      const fix = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: '0 2 * * *' });
      expect(fix.status).toBe(200);
      expect(store.getTask(task.id)?.cron).toBe('0 2 * * *');
    });

    it('accepts an edit into a schedule that never comes round', async () => {
      const task = store.createTask(taskInput({ name: 'nightly', cron: '0 2 * * *' }));

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: '0 0 31 2 *' });

      expect(res.status).toBe(200);
      expect(store.getTask(task.id)?.cron).toBe('0 0 31 2 *');
    });

    // The pair that only a combined check catches: each half is fine on its own,
    // and croner still refuses the two together.
    it('reads the new cron against the timezone it will actually run in', async () => {
      const task = store.createTask(taskInput({ name: 'nightly', cron: '0 2 * * *' }));

      const res = await request(fixtureServer)
        .patch(`/api/tasks/${task.id}`)
        .send({ cron: '0 2 * * *', timezone: 'Asia/Tokyo' });

      expect(res.status).toBe(200);
      expect(store.getTask(task.id)?.timezone).toBe('Asia/Tokyo');
    });
  });
});
