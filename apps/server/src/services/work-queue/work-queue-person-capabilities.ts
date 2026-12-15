/**
 * A person's work queue doors (DOR-3462) as capabilities the mount serves on
 * `/api/agents/{agentId}/work-queue` and `/api/work-queues/stopped` (ADR 261123-170830).
 * They read and change a queue's settings, which govern the agent's to-do turns; a
 * queue holds no items (DOR-5704).
 *
 * Every one is person-only (`http.audience: 'person'`): an agent reads and
 * changes queues with its own tools (`work-queue-capabilities.ts`), which carry
 * its turn's power and ask a person where they must. A signed-in person must
 * also be the Owner member: each door asks `memberMay` about the named action
 * `work_queue.owner_action` (spec `member-checks` §8.5).
 *
 * A domain of its own, beside the agents' `work-queue.*` tools in
 * `work-queue-capabilities.ts`, with its own deps; the ids share the
 * `work-queue.` namespace and never one of theirs.
 *
 * @module services/work-queue/work-queue-person-capabilities
 */
import { z } from 'zod';
import {
  changesWorkQueue,
  SetWorkQueuesStoppedRequestSchema,
  UpdateWorkQueueRequestSchema,
  WORK_QUEUE_CHANGE_REQUIRED,
  WorkQueueSchema,
} from '@dorkos/shared/work-queue-schemas';

import { type CapabilityHandlerContext } from '../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { CapabilityToolError } from '../core/capabilities/mcp-envelope.js';
import { memberMay } from '../core/member-checks/member-gate.js';
import type { WorkQueueService } from './work-queue-service.js';

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A person's work queue doors: the queue service and who is on the team. */
    workQueuePersonDeps?: {
      /** The work queue service. */
      service: Pick<WorkQueueService, 'read' | 'update' | 'setAllStopped'>;
      /**
       * Whether an agent with this Mesh id is on the team.
       *
       * @param agentId - The Mesh id.
       */
      agentExists(agentId: string): boolean;
    };
  }
}

/** What a person-only door reads from its deps. */
function queueOf(deps: CapabilityDeps) {
  if (!deps.workQueuePersonDeps) throw new Error('Work queue is unavailable.');
  return deps.workQueuePersonDeps;
}

/**
 * Refuse a caller who may not do `work_queue.owner_action` (spec `member-checks`
 * §8.5): a signed-in person who is not the Owner member. The person bar itself
 * is the mount's (`audience: 'person'`), and with login on it has already asked
 * for a browser session, so a user is present exactly when one must be compared.
 */
function assertOwner(context: CapabilityHandlerContext): void {
  if (!memberMay(context, 'work_queue.owner_action')) {
    throw new CapabilityToolError({ code: 'OWNER_ONLY', error: 'Only the owner can do this.' });
  }
}

/** The owner check, then the agent the path names: it must be on the team. */
function agentOf(deps: CapabilityDeps, agentId: string, context: CapabilityHandlerContext) {
  assertOwner(context);
  const queue = queueOf(deps);
  if (!queue.agentExists(agentId)) {
    throw new CapabilityToolError({
      code: 'WORK_QUEUE_AGENT_NOT_FOUND',
      error: 'No agent on the team has that id.',
    });
  }
  return queue;
}

/** The agent a path names. */
const AgentId = z.string().min(1).describe('The Mesh id of the agent whose queue this is.');
/** Why a person-only door is closed to agents, for the catalog. */
const PERSON_ONLY_NOTE = 'a person’s own queue controls; agents use the work queue tools';

/** `work-queue.view_queue`: one agent's queue, as a person sees it. */
const workQueueGetCapability = defineCapability({
  id: 'work-queue.view_queue',
  title: 'Open an agent’s work queue',
  description:
    'Whether the queue is on, how many of its to-do turns run at once, and what is stopping ' +
    'the next start.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ agentId: AgentId }),
  output: WorkQueueSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/agents/{agentId}/work-queue',
      audience: 'person',
    },
  },
  invoke: async (deps, input, context) =>
    agentOf(deps, input.agentId, context).service.read(input.agentId),
});

/** `work-queue.change_settings`: turn a queue on or off, or set how many run at once. */
const workQueueUpdateCapability = defineCapability({
  id: 'work-queue.change_settings',
  title: 'Change how an agent’s work queue runs',
  description:
    'Turn a queue on or off, or set how many of its to-do turns run at once. A queue is on, ' +
    'one at a time, until a person changes it.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z
    .object({ agentId: AgentId, ...UpdateWorkQueueRequestSchema.shape })
    .refine(changesWorkQueue, { message: WORK_QUEUE_CHANGE_REQUIRED }),
  output: WorkQueueSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/agents/{agentId}/work-queue',
      audience: 'person',
    },
  },
  invoke: async (deps, { agentId, ...changes }, context) =>
    agentOf(deps, agentId, context).service.update(agentId, changes),
});

/**
 * `work-queue.stop_all`: stop every agent's to-dos on this install from starting, or lift the stop.
 *
 * @internal Exported for testing.
 */
export const workQueueStopAllCapability = defineCapability({
  id: 'work-queue.stop_all',
  title: "Stop every agent's to-dos",
  description:
    "Stop every agent's to-dos from starting (`stopped: true`) or lift the stop. Chats already running keep going.",
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: SetWorkQueuesStoppedRequestSchema,
  output: SetWorkQueuesStoppedRequestSchema,
  surfaces: { http: { method: 'put', path: '/api/work-queues/stopped', audience: 'person' } },
  invoke: async (deps, input, context) => {
    assertOwner(context);
    queueOf(deps).service.setAllStopped(input.stopped);
    return { stopped: input.stopped };
  },
});

/** A person's work queue doors; on every server that runs work queues. */
export const workQueuePersonDomain: CapabilityDomain = {
  name: 'work-queue',
  assertDeps: queueOf,
  capabilities: [workQueueGetCapability, workQueueUpdateCapability, workQueueStopAllCapability],
};
