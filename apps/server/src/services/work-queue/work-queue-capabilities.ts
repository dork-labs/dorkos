/**
 * An agent's work queue tools: read a queue's settings and change them. The settings govern the
 * agent's to-do turns; a queue holds no items (DOR-5704). Every target and change is bound to the
 * approval card.
 *
 * @module services/work-queue/work-queue-capabilities
 */
import { z } from 'zod';
import { UpdateWorkQueueRequestSchema, WorkQueueSchema } from '@dorkos/shared/work-queue-schemas';
import {
  type CapabilityHandlerContext,
  type CapabilityInvocationContext,
} from '../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { CapabilityToolError } from '../core/capabilities/mcp-envelope.js';
import { isServerPrincipal } from '../connectors/principal/server-principal.js';
import { anotherAgentTurnRefusal, noteMarkedTurnRefusal } from '../connectors/access/turn-gate.js';
import type { WorkQueueService } from './work-queue-service.js';

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Queue policy and registered identities. */
    workQueueDeps?: {
      service: Pick<WorkQueueService, 'read' | 'update'>;
      agentIdForPath(agentPath: string): string | undefined;
      agentName(agentId: string): string | undefined;
    };
  }
}

const RefusalSchema = z.object({ ok: z.literal(false), code: z.string(), error: z.string() });
const QueueResult = z.union([
  z.object({ ok: z.literal(true), queue: WorkQueueSchema }),
  RefusalSchema,
]);
const Target = {
  agentId: z.string().min(1).optional().describe('The target agent; absent means your own queue.'),
};
const Settings = z.object({
  enabled: z.boolean(),
  target: z.number().int(),
});
const Configure = z.object({ ...Target, before: Settings, changes: UpdateWorkQueueRequestSchema });

function requireDeps(deps: CapabilityDeps) {
  if (!deps.workQueueDeps) throw new Error('Work queue is unavailable.');
  return deps.workQueueDeps;
}

/** Canonical turn for external runtimes; never an argument supplied by an agent. */
function sessionOf(
  context: CapabilityInvocationContext | CapabilityHandlerContext
): string | undefined {
  const principal = context.serverPrincipal;
  return principal && isServerPrincipal(principal) && principal.claims.kind === 'runtime'
    ? principal.claims.canonicalSessionId
    : context.sessionId;
}

/** What a marked turn's refused cross-agent queue change names on its Activity line (DOR-4023). */
const OTHER_QUEUE_ACTION = {
  id: 'work-queue.other_agent',
  title: "Change another agent's work queue",
};

/** Resolve both agents from server identity, refusing unsafe cross-agent turns before asking. */
function targetOf(
  deps: CapabilityDeps,
  input: { agentId?: string },
  context: CapabilityInvocationContext | CapabilityHandlerContext
) {
  const queue = requireDeps(deps);
  const identity = context.identity;
  if (!identity || identity.inactive)
    throw new CapabilityToolError({ code: 'NO_AGENT', error: 'This chat needs an active agent.' });
  const requester = queue.agentIdForPath(identity.agentPath);
  if (!requester)
    throw new CapabilityToolError({
      code: 'UNKNOWN_AGENT',
      error: 'This agent is not registered.',
    });
  const target = input.agentId ?? requester;
  const name = queue.agentName(target);
  if (!name)
    throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'The target agent was not found.' });
  if (target !== requester) {
    const caller = { sessionId: sessionOf(context), agentPath: identity.agentPath };
    const refusal = anotherAgentTurnRefusal(caller);
    if (refusal === 'GRANT_MARKED_TURN') noteMarkedTurnRefusal(caller, OTHER_QUEUE_ACTION);
    if (refusal)
      throw new CapabilityToolError({
        code: refusal,
        error: 'This turn cannot change another queue. Ask a person.',
      });
  }
  return { queue, requester, target, name, identity };
}

/** What a refused stop names on its Activity line. */
const STOP_QUEUE_ACTION = { id: 'work-queue.turn_off', title: 'Turn a work queue off' };

/**
 * Turning a queue off holds every to-do its agent was given, the owner's too, so a turn whose
 * words came from outside, or whose marks cannot be read, never does it by itself (Security,
 * DOR-5701). Narrowing is otherwise free, and a person can always turn it off.
 */
function refuseOutsideStop(
  context: CapabilityInvocationContext | CapabilityHandlerContext,
  agentPath: string
): void {
  const caller = { sessionId: sessionOf(context), agentPath };
  const refusal = anotherAgentTurnRefusal(caller);
  if (refusal !== 'GRANT_MARKED_TURN' && refusal !== 'GRANT_MARKS_UNREADABLE') return;
  if (refusal === 'GRANT_MARKED_TURN') noteMarkedTurnRefusal(caller, STOP_QUEUE_ACTION);
  throw new CapabilityToolError({
    code: refusal,
    error: 'This turn cannot turn a queue off. Ask a person.',
  });
}

function settings(queue: ReturnType<WorkQueueService['read']>) {
  return { enabled: queue.enabled, target: queue.target };
}

function configureTarget(
  deps: CapabilityDeps,
  input: z.infer<typeof Configure>,
  context: CapabilityInvocationContext | CapabilityHandlerContext
) {
  const target = targetOf(deps, input, context);
  if (
    JSON.stringify(settings(target.queue.service.read(target.target))) !==
    JSON.stringify(input.before)
  ) {
    throw new CapabilityToolError({
      code: 'STALE_QUEUE',
      error: 'The queue changed. Read it again before retrying.',
    });
  }
  return target;
}

/** Classify only against a before-value the handler checks again, never an unverified assertion. */
function configureDirection(raw: unknown): 'narrow' | 'widen' {
  const parsed = Configure.safeParse(raw);
  if (!parsed.success) return 'widen';
  const { before, changes } = parsed.data;
  return (changes.enabled === true && !before.enabled) ||
    (changes.target !== undefined && changes.target > before.target)
    ? 'widen'
    : 'narrow';
}

const mcp = (toolName: string, idempotentHint = false) => ({
  mcp: {
    toolName,
    servers: ['in-session', 'external'] as ('in-session' | 'external')[],
    annotations: { idempotentHint },
  },
});

/** Agents can read and configure queues, another agent's under Other agents. */
export const workQueueDomain: CapabilityDomain = {
  name: 'work-queue',
  assertDeps: requireDeps,
  capabilities: [
    defineCapability({
      id: 'work-queue.list',
      title: 'Read your work queue',
      tier: 'observe',
      area: null,
      areaNote: 'reading the caller’s own queue is always available',
      description:
        'Read your own queue settings, which govern your to-do turns, and what holds them now. Use the tool for reading another agent’s queue.',
      input: z.object({}),
      output: QueueResult,
      surfaces: mcp('work_queue_list', true),
      invoke: async (deps, input, context) => {
        const { queue, target } = targetOf(deps, input, context);
        return { ok: true as const, queue: queue.service.read(target) };
      },
    }),
    defineCapability({
      id: 'work-queue.read_agent',
      title: 'Read another work queue',
      tier: 'act',
      area: 'agents',
      description:
        'Read agentId’s queue settings and holds under Other agents. Asks a person by default. Cross-agent turn restrictions apply.',
      permissionDirectionForInput: () => 'widen',
      asksByDefault: true,
      approvalDisplayFields: ['agentId'],
      // The card names the target agent rather than its id.
      approvalSubject: { field: 'agentId', kind: 'agent' },
      input: z.object({ agentId: z.string().min(1) }),
      output: QueueResult,
      surfaces: mcp('work_queue_read_agent', true),
      invoke: async (deps, input, context) => {
        const { queue, target } = targetOf(deps, input, context);
        return { ok: true as const, queue: queue.service.read(target) };
      },
    }),
    defineCapability({
      id: 'work-queue.configure',
      title: 'Change work queue',
      tier: 'destructive',
      area: 'agents',
      description:
        'Change enabled or target on your queue or agentId; they govern its to-do turns. Supply current settings as before. Narrowing needs no Ask; widening asks a person unless they set this action to Allowed.',
      permissionDirectionForInput: configureDirection,
      approvalDisplayFields: ['agentId', 'before', 'changes'],
      // The card names the target agent rather than its id.
      approvalSubject: { field: 'agentId', kind: 'agent' },
      input: Configure,
      output: QueueResult,
      surfaces: mcp('work_queue_configure'),
      describeApprovalChange: async (deps, input, context) => {
        const { name } = configureTarget(deps, input, context);
        return `${name}\n${Object.entries(input.changes)
          .map(
            ([field, value]) =>
              `${field}: ${input.before[field as keyof typeof input.before]} → ${value}`
          )
          .join('\n')}`;
      },
      invoke: async (deps, input, context) => {
        const { queue, target, identity } = configureTarget(deps, input, context);
        if (input.changes.enabled === false) refuseOutsideStop(context, identity.agentPath);
        if (configureDirection(input) === 'widen' && !context.approval && !context.trusted)
          throw new CapabilityToolError({
            code: 'APPROVAL_REQUIRED',
            error: 'Turning a queue on or raising its target needs a person’s approval.',
          });
        return { ok: true as const, queue: queue.service.update(target, input.changes) };
      },
    }),
  ],
};
