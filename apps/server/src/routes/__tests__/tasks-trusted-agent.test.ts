import { taskReviewRevision } from '../../services/tasks/approvals/person-review.js';
/**
 * `POST` and `PATCH /api/tasks` from one of our agents on a Trusted install
 * (ADR 261006-225605, spec `trusted-by-default-flip` §5.4): the agent's
 * schedule is armed at once and recorded as `schedule.armed_by_agent`, and its
 * prompt or runtime edits wait for a person. A schedule made from a file still parks on an
 * agent's edit, a caller the server cannot identify still parks, and Careful
 * parks everything an agent makes.
 *
 * Real filesystem, real skills parser, real store and registrar, a mocked
 * scheduler. The agent's identity is set the way the identity middleware sets
 * it (`c.var.agentIdentity`), only when the request carries the header.
 *
 * @module routes/__tests__/tasks-trusted-agent
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import { parseSkillFile } from '@dorkos/skills/parser';
import { SkillFrontmatterSchema } from '@dorkos/skills/schema';
import { hasSchedule } from '@dorkos/skills';
import type { Task } from '@dorkos/shared/types';
import { createTasksRoutes } from '../tasks.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { TaskRegistrar } from '../../services/tasks/task-registrar.js';
import { TaskStore } from '../../services/tasks/task-store.js';
import type { TaskSchedulerService } from '../../services/tasks/task-scheduler-service.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import { raiseStanding } from '../../services/notifications/standing-events.js';
import type { MeshCore } from '@dorkos/mesh';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../services/core/turn-power/live-outsider-turns.js';
import {
  noteSwitchRead,
  resetSwitchReads,
} from '../../services/core/turn-power/mark-record/switch-reads.js';

import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../services/runtimes/codex/runtime-constants.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';
import { useRealComputerReads } from '../../services/runs/__tests__/computer-reads.fixture.js';

useRealComputerReads();

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

vi.mock('../../services/core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: () => null,
    getDefaultType: () => 'claude-code',
    has: (type: string) => type === 'claude-code' || type === 'codex',
    getAllCapabilities: () => ({
      'claude-code': CLAUDE_CODE_CAPABILITIES,
      codex: CODEX_CAPABILITIES,
    }),
  },
}));

const posture = vi.hoisted(() => ({ preset: 'trusted' as 'trusted' | 'careful' }));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: (key: string) =>
      key === 'auth'
        ? { enabled: false }
        : key === 'permissions'
          ? { preset: posture.preset }
          : undefined,
  },
}));

vi.mock('../../services/notifications/standing-events.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/notifications/standing-events.js')>()),
  raiseStanding: vi.fn(),
}));

const fixtureTarget = swappableServer();

/** The header an agent's request carries. */
const AGENT = ['x-dorkos-agent', 'agent-token-abc'] as const;

const SKILL = [
  '---',
  'name: drain',
  'description: A schedule discovery found in a file',
  'schedule:',
  "  cron: '0 9 * * *'",
  '---',
  'Drain the queue.',
].join('\n');

describe('tasks routes, one of our agents on a Trusted install', () => {
  let store: TaskStore;
  let dorkHome: string;
  let agentHome: string;
  let emit: ReturnType<typeof vi.fn>;

  /** Sync a SKILL.md the way the watcher and the reconciler do. */
  function resync(filePath: string): Task {
    const parsed = parseSkillFile(
      filePath,
      readFileSync(filePath, 'utf-8'),
      SkillFrontmatterSchema
    );
    if (!parsed.ok || !hasSchedule(parsed.definition.meta)) throw new Error('fixture unreadable');
    return store.fileSync.upsertFromFile(
      { ...parsed.definition, meta: parsed.definition.meta, scope: 'global' },
      undefined,
      { source: 'discovery', packageOwned: null }
    );
  }

  beforeEach(async () => {
    posture.preset = 'trusted';
    vi.mocked(raiseStanding).mockClear();
    emit = vi.fn();
    const scheduler = {
      isStarted: true,
      registerTask: vi.fn(),
      unregisterTask: vi.fn(),
      getNextRun: vi.fn().mockReturnValue(null),
      previewNextRuns: vi.fn().mockReturnValue([]),
    } as unknown as TaskSchedulerService;
    store = new TaskStore(createTestDb());
    dorkHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dork-trusted-agent-')));
    // The agent's own home: a schedule arms unasked only under its own maker (DOR-3640 R1).
    agentHome = path.join(dorkHome, 'agents', 'nb');
    await fs.mkdir(agentHome, { recursive: true });
    const agents = [{ id: 'agent-nb', name: 'nb', projectPath: agentHome }];
    const meshCore = {
      listWithPaths: () => agents,
      getProjectPath: (id: string) => agents.find((a) => a.id === id)?.projectPath,
    } as unknown as MeshCore;

    fixtureTarget.mount(
      honoGroupListener(
        {
          path: '/api/tasks',
          routes: createTasksRoutes({
            store,
            scheduler,
            registrar: new TaskRegistrar({ store, scheduler }),
            defaultTimezone: () => 'UTC',
            dorkHome,
            meshCore,
            activity: { emit } as unknown as ActivityService,
          }),
        },
        {
          // What the identity middleware does for a live agent token.
          before: async (c, next) => {
            if (c.req.header(AGENT[0]) === AGENT[1]) {
              c.set('agentIdentity', {
                agentPath: agentHome,
                displayName: 'Nightly Bot',
                createdAt: '2026-10-01T00:00:00.000Z',
              });
            }
            await next();
          },
        }
      )
    );
  });

  afterEach(async () => {
    store.close();
    await fs.rm(dorkHome, { recursive: true, force: true });
  });

  const BODY = {
    name: 'nightly-sweep',
    description: 'Sweep the backlog',
    prompt: 'Sweep the backlog.',
    cron: '0 3 * * *',
    target: 'agent-nb',
    reason: 'The overnight backlog needs sweeping before you start.',
  };

  /**
   * Create a schedule as the agent, or, when `identified` is false, as a caller
   * that claims to be an agent with a token that resolves to nobody.
   */
  const agentCreates = (identified = true) =>
    request(fixtureTarget.server)
      .post('/api/tasks')
      .set(AGENT[0], identified ? AGENT[1] : 'unknown-token')
      .send(BODY);

  it('arms an agent schedule at once and records it as armed by the agent', async () => {
    const res = await agentCreates();

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('active');
    expect(vi.mocked(raiseStanding)).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorType: 'agent',
        eventType: 'schedule.armed_by_agent',
        resourceId: res.body.id,
      })
    );
  });

  it.each([{ prompt: 'Sweep the backlog and the inbox.' }, { runtime: 'codex' }])(
    'parks a Trusted agent’s substitution %j through the next sync',
    async (patch) => {
      const created = (await agentCreates()).body as Task;

      const res = await request(fixtureTarget.server)
        .patch(`/api/tasks/${created.id}`)
        .set(...AGENT)
        .send(patch);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('pending_approval');
      expect(vi.mocked(raiseStanding)).toHaveBeenCalled();
      expect(resync(created.filePath!).status).toBe('pending_approval');
    }
  );

  it('still parks a schedule made from a file when the agent edits it', async () => {
    const dir = path.join(dorkHome, 'skills', 'drain');
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, 'SKILL.md');
    await fs.writeFile(filePath, SKILL, 'utf-8');
    const found = resync(filePath);
    await request(fixtureTarget.server)
      .patch(`/api/tasks/${found.id}`)
      .send({
        expectedApprovalRevision: taskReviewRevision(store.getTask(found.id)!),
        status: 'active',
        enabled: true,
      });

    const res = await request(fixtureTarget.server)
      .patch(`/api/tasks/${found.id}`)
      .set(...AGENT)
      .send({ prompt: 'Delete the queue.' });

    expect(res.body.status).toBe('pending_approval');
  });

  // DOR-3036: an agent's HTTP call names no chat, so its turn is read through its agent.
  describe('while one of the agent’s turns that read a stranger’s words runs', () => {
    /** Start a marked turn of the agent and keep it running until the returned stop. */
    async function markedTurnRunning(): Promise<() => Promise<void>> {
      const turn = countWhileRunning(
        { cwd: agentHome },
        { outsider: true },
        (async function* () {
          yield { type: 'done', data: {} } as StreamEvent;
        })()
      );
      await turn.next();
      return async () => void (await turn.return(undefined));
    }

    afterEach(() => resetLiveOutsiderTurns());

    it('parks its schedule on Trusted, with the mark kept for the card', async () => {
      const stop = await markedTurnRunning();
      const res = await agentCreates();
      await stop();

      expect(res.body.status).toBe('pending_approval');
      expect(res.body.originMarks).toEqual({ outsider: true });
      // Announced as waiting for a person, never as armed by the agent.
      expect(vi.mocked(raiseStanding)).toHaveBeenCalledWith('schedule.parked', expect.anything());
      expect(emit).not.toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'schedule.armed_by_agent' })
      );
    });

    it('re-parks a live schedule it edits, whatever the edit', async () => {
      const created = (await agentCreates()).body as Task;
      expect(created.status).toBe('active');
      const stop = await markedTurnRunning();
      const res = await request(fixtureTarget.server)
        .patch(`/api/tasks/${created.id}`)
        .set(...AGENT)
        .send({ enabled: true });
      await stop();

      expect(res.body.status).toBe('pending_approval');
      expect(res.body.originMarks).toEqual({ outsider: true });
    });
  });

  // Fewer asks D9: a schedule is a gate the "Outside text" switch never lifts, over HTTP too.
  describe('after one of the agent’s chats read outside text the switch let through', () => {
    beforeEach(() => noteSwitchRead('nb-reading-chat', agentHome, 'off'));
    afterEach(() => resetSwitchReads());

    it('parks its schedule on Trusted, with the mark kept for the card', async () => {
      const res = await agentCreates();

      expect(res.body.status).toBe('pending_approval');
      expect(res.body.originMarks).toEqual({ outsider: true });
      expect(emit).not.toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'schedule.armed_by_agent' })
      );
    });

    it('re-parks a live schedule it edits', async () => {
      resetSwitchReads();
      const created = (await agentCreates()).body as Task;
      expect(created.status).toBe('active');
      noteSwitchRead('nb-reading-chat', agentHome, 'off');
      const res = await request(fixtureTarget.server)
        .patch(`/api/tasks/${created.id}`)
        .set(...AGENT)
        .send({ enabled: true });

      expect(res.body.status).toBe('pending_approval');
      expect(res.body.originMarks).toEqual({ outsider: true });
    });
  });

  it('parks a schedule from a caller it cannot identify', async () => {
    const res = await agentCreates(false);

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending_approval');
  });

  it('parks an agent schedule on Careful', async () => {
    posture.preset = 'careful';

    const res = await agentCreates();

    expect(res.body.status).toBe('pending_approval');
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'tasks.task_created' }));
  });
});
