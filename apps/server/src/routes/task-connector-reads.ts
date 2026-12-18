/**
 * `POST /api/tasks/:id/connector-reads`: a person approves the connected-app reads a schedule's
 * file asks for, exactly as they saw them matched (DOR-4832). Each must still resolve to that
 * account and revision, or nothing is stored (412). What they saw comes from the
 * `tasks.view_connector_reads` capability (`GET` on the same path).
 *
 * Approving gives a later unattended run a read, so it is guarded like approving an allow list:
 * a person only, never from the network, and it waits for the owner to confirm it's them.
 *
 * @module routes/task-connector-reads
 */
import type { Hono } from 'hono';
import { ApproveTaskConnectorReadsRequestSchema } from '@dorkos/shared/schemas';
import { approvedConnectorReadRule } from '@dorkos/shared/connector-read-requests';
import { readJsonBody } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { clearsTheAgentBar } from '../lib/caller-authority.js';
import { readActivityActor } from '../services/record/activity/activity-actor.js';
import {
  approveConnectorReads,
  resolveConnectorReads,
  type ConnectorReadDeps,
} from '../services/tasks/connector-reads/resolve-connector-reads.js';
import { broadcastTasksChanged } from '../services/tasks/task-sse-events.js';
import type { TaskStore } from '../services/tasks/task-store.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import { taskProblem } from './task-problem.js';
import { operatorOnlyTaskRefusal } from './task-route-answers.js';
import { networkScheduleRefusal } from './task-network-guard.js';
import { holdTaskArm } from './task-arm-raise.js';

/** What the two routes read. */
export interface TaskConnectorReadsDeps {
  store: TaskStore;
  /** The owner-side connector listing; absent when connections are off. */
  connectorReads?: ConnectorReadDeps;
  activity?: ActivityService;
}

const TASK_NOT_FOUND = { error: 'Task not found', code: 'task_not_found' } as const;
const CONNECTIONS_OFF = {
  error: 'Connected apps are off',
  code: 'connector_reads_unavailable',
  message: 'Connected apps are off on this computer.',
} as const;
const NO_AGENT = {
  error: 'This schedule has no agent',
  code: 'connector_reads_no_agent',
  message: 'Give this schedule an agent before it reads from connected apps.',
} as const;
const BAD_APPROVAL = {
  error: 'Invalid approval',
  code: 'invalid_connector_read_approval',
  message: 'Approve the reads the schedule shows.',
} as const;

/**
 * Mount the route on the Tasks router.
 *
 * @param router - The Tasks router, mounted at `/api/tasks`.
 * @param deps - The store, the connector listing and the activity feed.
 */
export function mountTaskConnectorReads(router: Hono<ApiEnv>, deps: TaskConnectorReadsDeps): void {
  router.post('/:id/connector-reads', async (c) => {
    const caller = honoRequestFacts(c);
    const parsed = ApproveTaskConnectorReadsRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return taskProblem(c, BAD_APPROVAL, 400);
    const { reads } = parsed.data;
    // Guarded exactly as approving the same rules in an allow list.
    const asRules = {
      approvedAllow: reads.map((r) =>
        approvedConnectorReadRule(r.connectionId, r.operationRevisionId)
      ),
    };
    const refusal = operatorOnlyTaskRefusal(asRules, clearsTheAgentBar(caller));
    if (refusal) return taskProblem(c, refusal, 403);
    const id = c.req.param('id');
    const existing = deps.store.getTask(id);
    if (!existing) return taskProblem(c, TASK_NOT_FOUND, 404);
    const networkRefusal = networkScheduleRefusal(caller, asRules, existing);
    if (networkRefusal) return taskProblem(c, networkRefusal, 403);
    const connectorReads = deps.connectorReads;
    if (!connectorReads) return taskProblem(c, CONNECTIONS_OFF, 409);
    return holdTaskArm(c, {
      target: `scheduled-task:${id}`,
      input: { reads },
      reason: 'Let this scheduled task read from a connected app on its own.',
      run: async (confirming) => {
        // Read again after the confirmation: the file or the grants may have moved meanwhile.
        const task = deps.store.getTask(id);
        if (!task) return taskProblem(c, TASK_NOT_FOUND, 404);
        const current = await resolveConnectorReads(connectorReads, task);
        if (!task.agentId) return taskProblem(c, NO_AGENT, 400);
        const outcome = approveConnectorReads(
          current,
          reads,
          task.approvedConnectorReads ?? [],
          task.agentId
        );
        if (!outcome.ok) {
          return taskProblem(
            c,
            {
              error: 'This read changed',
              code: 'connector_read_changed',
              message: 'A read changed since you looked. Look again.',
            },
            412
          );
        }
        deps.store.runControls.set(id, { approvedConnectorReads: outcome.approved });
        broadcastTasksChanged();
        const label = task.displayName ?? task.name;
        deps.activity?.emit({
          ...readActivityActor(confirming),
          category: 'tasks',
          eventType: 'tasks.task_approved',
          resourceType: 'schedule',
          resourceId: id,
          resourceLabel: label,
          summary: `Let scheduled task ${label} make ${reads.length === 1 ? '1 connected-app read' : `${reads.length} connected-app reads`} on its own`,
          linkPath: '/',
        });
        return c.json({
          reads: await resolveConnectorReads(connectorReads, deps.store.getTask(id) ?? task),
        });
      },
    });
  });
}
