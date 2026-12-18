/**
 * A schedule's connected-app reads (DOR-4832): the read behind `tasks.view_connector_reads`
 * shows what each request in the file matches, and over HTTP a person approves exactly that,
 * after confirming it's them; the network is refused; a read that moved since the person looked
 * is refused; and a run gets a rule only while the file asks. Real sign-in, real store, made-up
 * names.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { pulseSchedules } from '@dorkos/db';
import { TaskStore } from '../../services/tasks/task-store.js';
import { TaskRegistrar } from '../../services/tasks/task-registrar.js';
import type { TaskSchedulerService } from '../../services/tasks/task-scheduler-service.js';
import type { ConnectorReadDeps } from '../../services/tasks/connector-reads/resolve-connector-reads.js';
import { taskTurnOpts } from '../../services/tasks/task-append.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { createTasksRoutes } from '../tasks.js';
import { taskViewReader } from '../task-view-reader.js';
import type { TasksRouterDeps } from '../tasks-deps.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';
const CREATE = 'linear:LINEAR_CREATE_LINEAR_ISSUE';
const RULE = 'mcp__dorkos__connectors_execute_read(conn-northwind:rev-list-new)';
const SEEN = { request: LIST, connectionId: 'conn-northwind', operationRevisionId: 'rev-list-new' };

function op(id: string, slug: string, version: string, kind = 'read') {
  return {
    operationRevisionId: id,
    operationSlug: slug,
    toolkitVersion: version,
    capabilityClassification: kind,
  };
}

/** Northwind's one Linear account, with two revisions of the list read and one write. */
const northwindAccess: ConnectorReadDeps['access'] = {
  listConnections: async () => ({
    connections: [
      { connectionId: 'conn-northwind', toolkit: 'linear', label: 'Northwind', status: 'active' },
    ],
  }),
  listOperations: async () => ({
    operations: [
      op('rev-list-old', 'LINEAR_LIST_LINEAR_ISSUES', '20261101_00'),
      op('rev-list-new', 'LINEAR_LIST_LINEAR_ISSUES', '20261211_00'),
      op('rev-create', 'LINEAR_CREATE_LINEAR_ISSUE', '20261211_00', 'write'),
    ],
  }),
};

describe('a schedule’s connected-app reads', () => {
  let store: TaskStore;
  let taskId: string;
  const home = mkdtempSync(path.join(tmpdir(), 'task-connector-reads-'));
  const scheduler = {
    registerTask: vi.fn(),
    unregisterTask: vi.fn(),
    getNextRun: () => null,
    previewNextRuns: () => [],
    getActiveRunCount: () => 0,
    isRegistered: () => false,
  } as unknown as TaskSchedulerService;
  let deps: TasksRouterDeps;
  const owner = frontDoorStepUpHarness(() => {
    store = new TaskStore(owner.db());
    deps = {
      store,
      scheduler,
      registrar: new TaskRegistrar({ store, scheduler }),
      defaultTimezone: () => 'UTC',
      dorkHome: home,
      connectorReads: {
        access: northwindAccess,
        owner: () => ({ kind: 'local_install', installationId: 'install-1' }) as never,
      },
    };
    return [{ path: '/api/tasks', routes: createTasksRoutes(deps) }];
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  beforeEach(() => {
    resetHeldStepUpsForTests();
    const name = `northwind-triage-${store.getTasks().length}`;
    taskId = store.createTask({
      name,
      filePath: path.join(home, name, 'SKILL.md'),
      description: 'Triage Northwind issues',
      prompt: 'Triage Northwind issues.',
      cron: '0 8 * * *',
      agentId: 'agent-northwind',
    }).id;
    fileAsks([LIST, CREATE]);
  });

  /** What the schedule's file asks for, as a sync would leave it. */
  function fileAsks(requests: string[]) {
    owner
      .db()
      .update(pulseSchedules)
      .set({ requestedConnectorReads: JSON.stringify(requests) })
      .where(eq(pulseSchedules.id, taskId))
      .run();
  }

  /** Approve, then confirm it's the owner, and answer what the held write answered. */
  async function approve(reads: unknown[]) {
    const held = await owner.call('post', `/api/tasks/${taskId}/connector-reads`).send({ reads });
    expect(held.status).toBe(428);
    return (await owner.confirm(held.body.heldActionId)).body;
  }

  it('matches each request to the one account and the newest read, and refuses a write', async () => {
    expect(await taskViewReader(deps).connectorReads(taskId)).toEqual([
      {
        request: LIST,
        toolkit: 'linear',
        operationSlug: 'LINEAR_LIST_LINEAR_ISSUES',
        status: 'ready',
        connectionId: 'conn-northwind',
        connectionLabel: 'Northwind',
        operationRevisionId: 'rev-list-new',
        toolkitVersion: '20261211_00',
      },
      {
        request: CREATE,
        toolkit: 'linear',
        operationSlug: 'LINEAR_CREATE_LINEAR_ISSUE',
        status: 'refused',
        reason: 'not_a_read',
      },
    ]);
  });

  it('stores exactly what the owner saw once they confirm, and the run gets that one rule', async () => {
    const answer = await approve([SEEN]);
    expect(answer).toMatchObject({ ok: true, status: 200 });
    expect(answer.result.reads[0]).toMatchObject({ request: LIST, status: 'approved' });
    const task = store.getTask(taskId)!;
    expect(task.approvedConnectorReads).toEqual([{ ...SEEN, agentId: 'agent-northwind' }]);
    expect(taskTurnOpts(task, { id: 'run-1', trigger: 'scheduled' } as never)).toMatchObject({
      taskApprovedAllow: [RULE],
    });
  });

  it('refuses a revision the owner did not see, and a write, storing nothing', async () => {
    const older = await approve([{ ...SEEN, operationRevisionId: 'rev-list-old' }]);
    expect(older).toMatchObject({ status: 412 });
    const write = await approve([
      { request: CREATE, connectionId: 'conn-northwind', operationRevisionId: 'rev-create' },
    ]);
    expect(write).toMatchObject({ status: 412 });
    expect(store.getTask(taskId)?.approvedConnectorReads).toBeUndefined();
  });

  it('refuses an approval from the network, with nothing held', async () => {
    const res = await owner
      .call('post', `/api/tasks/${taskId}/connector-reads`, 'lan')
      .send({ reads: [SEEN] });
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(store.getTask(taskId)?.approvedConnectorReads).toBeUndefined();
  });

  it('gives a run no rule once the file stops asking, or the schedule moves to another agent', async () => {
    await approve([SEEN]);
    const run = { id: 'run-2', trigger: 'scheduled' } as never;
    owner
      .db()
      .update(pulseSchedules)
      .set({ agentId: 'agent-other' })
      .where(eq(pulseSchedules.id, taskId))
      .run();
    expect(taskTurnOpts(store.getTask(taskId)!, run).taskApprovedAllow).toBeUndefined();
    owner
      .db()
      .update(pulseSchedules)
      .set({ agentId: 'agent-northwind' })
      .where(eq(pulseSchedules.id, taskId))
      .run();
    fileAsks([CREATE]);
    expect(taskTurnOpts(store.getTask(taskId)!, run).taskApprovedAllow).toBeUndefined();
  });

  it('drops the read approval when the schedule’s approval is withdrawn', async () => {
    await approve([SEEN]);
    store.approvals.withdrawApproval(taskId);
    expect(store.getTask(taskId)?.approvedConnectorReads).toBeUndefined();
  });
});
