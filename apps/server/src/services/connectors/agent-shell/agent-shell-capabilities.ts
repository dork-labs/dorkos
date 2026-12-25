/**
 * The agent-shell connector doors (DOR-5645): a command in an agent's own shell (the `flow`
 * command's DorkOS transport) reaches the chat's connected apps exactly as that chat's MCP tools
 * do, and no other way.
 *
 * Three capabilities, each HTTP-only behind the `agent-shell` caller bar (no MCP surface of any
 * kind, no CLI verb): list one account's granted operations, run one read, run one write. None
 * runs a destructive operation. Each is a thin door: it takes the calling chat's own runtime
 * principal for this one call and runs the real `connectors.list_granted_operations`,
 * `connectors.execute_read` or `connectors.execute_write` through the registry with it. The read
 * door also takes one read-only Linear query in place of an exact action, and runs it through the
 * surface-less `connectors.execute_linear_query`, which only this door reaches. So the
 * allowance, the grants, the marked-turn holds, the outside-words marks (with the connection's own
 * source), the spending rules, the approval card and the audit row are the MCP path's own, keyed
 * on the same capability ids; only the audit row's surface differs (`flow-cli`).
 *
 * The principal comes only from the chat the bar resolved from the verified agent token's live
 * hold (`context.chatTurn`), never from the input. It is resolved for this one call, checked to
 * name that same chat and agent, handed to the one inner call, and never stored or returned. A
 * read that finishes after the chat's turn ended answers `call_ended` and returns nothing.
 *
 * @module services/connectors/agent-shell/agent-shell-capabilities
 */
import { z } from 'zod';
import { ConnectionIdSchema } from '@dorkos/shared/connector-schemas';
import { PROBLEM_CODES } from '@dorkos/shared/problem';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import { sessionAccountFacts } from '../../core/member-checks/member-directory.js';
import { isServerPrincipal } from '../principal/server-principal.js';
import { errorClass, orUnknownFailure } from '../unknown-failure.js';
import {
  LINEAR_QUERY_CAPABILITY_ID,
  LinearQueryInputSchema,
} from '../execution/linear-query/linear-query-capability.js';
import { logger } from '../../../lib/logger.js';

/**
 * The ids of the three doors.
 *
 * @public Only its type is used. Awaiting Security on dropping the value (ask goes Dec 14; tracked in the DOR-4629 follow-ups issue). Remove this tag when they answer.
 */
export const AGENT_SHELL_CAPABILITY_IDS = [
  'connectors.shell_list_granted_operations',
  'connectors.shell_execute_read',
  'connectors.shell_execute_write',
] as const;

const refusedFor = (code: 'CHAT_TOKEN_REQUIRED' | 'CALL_ENDED'): CapabilityToolError =>
  new CapabilityToolError({
    code,
    error:
      code === 'CALL_ENDED'
        ? PROBLEM_CODES.call_ended.title
        : PROBLEM_CODES.chat_token_required.title,
  });

/** Whether the bar's chat is still mid-turn, by the same reads the bar made. */
function stillLive(deps: CapabilityDeps, chatId: string): boolean {
  const reads = deps.chatTurnDeps;
  return (
    reads !== undefined && (reads.liveRun(chatId) !== undefined || reads.projectorBusy(chatId))
  );
}

/**
 * The calling chat's own runtime principal, for this one call.
 *
 * @param deps - The registry's deps: the principal port and the chat-turn reads.
 * @param context - The handler context; only `context.chatTurn`, which the bar set, is read.
 * @throws `CALL_ENDED` when the chat's turn ended, `CHAT_TOKEN_REQUIRED` for anything else.
 */
async function shellPrincipal(
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): Promise<ServerPrincipalProof> {
  const chat = context.chatTurn;
  const port = deps.agentShellPrincipals;
  if (!chat || !port || !deps.chatTurnDeps) throw refusedFor('CHAT_TOKEN_REQUIRED');
  let principal: ServerPrincipalProof | undefined;
  try {
    principal = await port.forChat(chat.chatId);
  } catch (error) {
    // A retired turn or a lost lease: the caller hears only the fixed answer below.
    logger.debug('[agent-shell] the chat’s connector principal did not resolve', {
      error: errorClass(error),
    });
    principal = undefined;
  }
  if (!principal || !isServerPrincipal(principal)) {
    throw refusedFor(stillLive(deps, chat.chatId) ? 'CHAT_TOKEN_REQUIRED' : 'CALL_ENDED');
  }
  const { claims } = principal;
  const sameChat =
    claims.kind === 'runtime' &&
    deps.chatTurnDeps.resolveChat(claims.canonicalSessionId) === chat.chatId &&
    claims.agentPath === chat.agentPath;
  if (!sameChat) throw refusedFor('CHAT_TOKEN_REQUIRED');
  return principal;
}

/** One door onto one real connector capability. */
function shellDoor<Input extends z.ZodType, Output extends z.ZodType>(spec: {
  id: (typeof AGENT_SHELL_CAPABILITY_IDS)[number];
  /** The real capability this door runs, chosen by the input's shape. */
  target: (input: z.infer<Input>) => string;
  title: string;
  description: string;
  input: Input;
  output: Output;
  http: { method: 'get' | 'post'; path: string };
  /** A read: what it returns is the app's text, so nothing is returned once the turn ended. */
  read: boolean;
}) {
  return defineCapability({
    id: spec.id,
    title: spec.title,
    description: spec.description,
    // A door only: the call it makes carries the real tier, gate and card.
    tier: 'observe',
    area: null,
    areaNote: 'connected accounts have their own grant model',
    // A card is the real call's (a write's, or a paid read's spend ask); its retry brings the
    // token back through this same door.
    forwardsApproval: true,
    input: spec.input,
    output: spec.output,
    surfaces: {
      http: { ...spec.http, callerBar: 'agent-shell', precheck: 'connector-store' },
    },
    invoke: async (deps, input, context) =>
      orUnknownFailure(spec.id, async () => {
        const registry = deps.registry;
        if (!registry) throw new Error(`${spec.id} invoked before the registry was back-written.`);
        const target = spec.target(input);
        // Connected apps are not running on this server: nothing to reach, and nothing to say why.
        if (!registry.get(target)) {
          throw new CapabilityToolError({
            code: 'TEMPORARILY_UNAVAILABLE',
            error: 'Connected apps are not running on this DorkOS.',
          });
        }
        const principal = await shellPrincipal(deps, context);
        const claims = principal.claims as Extract<typeof principal.claims, { kind: 'runtime' }>;
        // The turn may have ended while the principal resolved: nothing runs for a turn that is over.
        if (!stillLive(deps, context.chatTurn!.chatId)) throw refusedFor('CALL_ENDED');
        const result = await registry.invoke(target, input, {
          ...(context.identity ? { identity: context.identity } : {}),
          ...sessionAccountFacts(context),
          sessionId: claims.canonicalSessionId,
          serverPrincipal: principal,
          connectorSurface: 'cli',
          auditSurface: 'flow-cli',
          ...(context.signal ? { signal: context.signal } : {}),
          ...(context.approvalToken ? { approvalToken: context.approvalToken } : {}),
          retryChannel: 'http-header',
        });
        if (spec.read && !stillLive(deps, context.chatTurn!.chatId)) throw refusedFor('CALL_ENDED');
        return result as z.infer<Output>;
      }),
  });
}

/**
 * The door's input: the execution target with its arguments as any JSON object. A flat mirror,
 * because the API document's generator cannot walk the recursive argument schema; the real
 * capability the door calls parses the stricter one (`ConnectorExecutionTargetSchema`).
 */
const ShellExecutionInputSchema = z
  .object({
    connectionId: ConnectionIdSchema,
    operationRevisionId: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();

/**
 * The read door's input: one exact read (`operationRevisionId` with `arguments`), or one read-only
 * Linear query on a Linear account this agent holds Read on (`linearQuery`, DOR-5645). Exactly one
 * of the two. One flat object, as every capability input is, so the API document can show it.
 */
const ShellReadInputSchema = z
  .object({
    connectionId: ConnectionIdSchema,
    operationRevisionId: z.string().min(1).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    linearQuery: LinearQueryInputSchema.shape.linearQuery.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const exact = input.operationRevisionId !== undefined && input.arguments !== undefined;
    const half = (input.operationRevisionId === undefined) !== (input.arguments === undefined);
    if (half || exact === (input.linearQuery !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Send operationRevisionId with arguments, or linearQuery: exactly one.',
      });
    }
  });

const WHO =
  'Only for a command in a DorkOS chat’s own shell, during that chat’s turn, by its agent token.';

/** The three agent-shell connector doors. */
const AGENT_SHELL_CAPABILITIES = [
  shellDoor({
    id: 'connectors.shell_list_granted_operations',
    target: () => 'connectors.list_granted_operations',
    title: 'List granted operations from an agent’s shell',
    description: `List the operations this chat's agent may run on one connected account. ${WHO}`,
    input: z.object({ connectionId: ConnectionIdSchema }).strict(),
    output: z.unknown(),
    http: { method: 'get', path: '/api/shell/connections/{connectionId}/operations' },
    read: true,
  }),
  shellDoor({
    id: 'connectors.shell_execute_read',
    target: (input) =>
      input.linearQuery === undefined ? 'connectors.execute_read' : LINEAR_QUERY_CAPABILITY_ID,
    title: 'Run a read from an agent’s shell',
    description:
      'Run one granted read operation on one connected account, or one read-only Linear query ' +
      `on a Linear account this agent holds Read on. ${WHO}`,
    input: ShellReadInputSchema,
    output: z.unknown(),
    http: { method: 'post', path: '/api/shell/connector-reads' },
    read: true,
  }),
  shellDoor({
    id: 'connectors.shell_execute_write',
    target: () => 'connectors.execute_write',
    title: 'Run a write from an agent’s shell',
    description: `Run one granted write operation on one connected account. ${WHO}`,
    input: ShellExecutionInputSchema,
    output: z.unknown(),
    http: { method: 'post', path: '/api/shell/connector-writes' },
    read: false,
  }),
];

/**
 * The agent-shell doors' domain. Registered on every server, so the API document and the served
 * routes agree: a door on a server with no connected apps answers that it cannot reach them.
 */
export const agentShellDomain: CapabilityDomain = {
  name: 'connectors',
  capabilities: AGENT_SHELL_CAPABILITIES,
};
