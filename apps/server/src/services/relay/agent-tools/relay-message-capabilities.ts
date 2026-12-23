/**
 * The relay messaging and chat route tools as capabilities (spec
 * `computer-side-starts-alone` §5.1, C9b): `relay_list_endpoints`,
 * `relay_notify_user`, `binding_list`, `binding_create`, `binding_delete` and
 * `binding_list_sessions` left the hand gate and Claude Code's folder, and the
 * registry now gates them.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, an approval, the card, `HUB_OWNED_ACTIONS`, the
 *   outside-words read and the audit name keep that id. Tiers, areas, card
 *   fields and `binding_create`'s named subject are the hand table's rows, except
 *   that a card names a connection, a chat and a chat route as such, not as bare
 *   ids (`approvalView`).
 *   `binding_delete` stays destructive to an MCP client (`destructiveHint`),
 *   as its preset had it, below the `destructive` tier.
 * - **The local token.** `relay_list_endpoints` and `binding_list` need the
 *   local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
 * - **Who calls them where.** `relay_notify_user` is in-session only, including
 *   the native runtime listener for Codex, OpenCode and Doe, which shows both
 *   messaging tools and the chat route tools.
 *   `binding_list_sessions` is in-session only. The other four are also on
 *   external `/mcp`.
 * - **Where they run.** The relay tools only while Relay runs, the chat route
 *   tools only while the chat-connection manager runs, and `relay_notify_user`
 *   only while both do: the conditions each handler already refused without.
 * - **Who is sending.** `relay_notify_user` sends as the agent the registry
 *   verified for the session, never one named in its arguments.
 *
 * @module services/relay/agent-tools/relay-message-capabilities
 */
import { z } from 'zod';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { BINDING_TOOL_NAMES } from '../../core/tool-names/tool-names.js';
import type { ChatRouteRemovedRecorder } from './binding-tools.js';
import {
  AdapterBindingSchema,
  RELAY_MESSAGE_TOOL_NAMES,
  type CreateBindingRequest,
} from '@dorkos/shared/relay-schemas';
import { createChatRoute } from '../chat-routes/chat-route-writes.js';
import { chatRouteCallerOf, chatRouteWriteDeps } from '../chat-routes/chat-route-capabilities.js';
import { WIDEN_PATH } from '../chat-routes/chat-route-words.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /**
     * Records a removed chat route in the Activity feed, naming who removed it. Built at boot
     * where the feed is (`startup/steps/capability-wiring/route-door-deps.ts`).
     */
    recordChatRouteRemoved?: ChatRouteRemovedRecorder;
  }
}
import {
  LIST_ENDPOINTS_DESCRIPTION,
  NOTIFY_USER_DESCRIPTION,
  NOTIFY_USER_INPUT,
  createRelayListEndpointsHandler,
  createRelayNotifyUserHandler,
  senderIdentityOf,
} from './relay-message-tools.js';
import {
  BINDING_CREATE_DESCRIPTION,
  BINDING_CREATE_INPUT,
  BINDING_DELETE_DESCRIPTION,
  BINDING_DELETE_INPUT,
  BINDING_LIST_DESCRIPTION,
  BINDING_LIST_SESSIONS_DESCRIPTION,
  BINDING_LIST_SESSIONS_INPUT,
  createBindingDeleteHandler,
  createBindingListHandler,
  createBindingListSessionsHandler,
} from './binding-tools.js';
import { checkedNotifyTargetLabel } from '../notify-target.js';
import { checkedCallTarget } from './notify-call-target.js';

const [LIST_ENDPOINTS, NOTIFY_USER] = RELAY_MESSAGE_TOOL_NAMES;
const [LIST_BINDINGS, CREATE_BINDING, DELETE_BINDING, LIST_BINDING_CHATS] = BINDING_TOOL_NAMES;

/** Every tool's MCP name. */
type AnyToolName = (typeof RELAY_MESSAGE_TOOL_NAMES)[number] | (typeof BINDING_TOOL_NAMES)[number];

/** The tools `runTool` runs: every one but `binding_create`, which runs the chat route writes. */
type ToolName = Exclude<AnyToolName, typeof CREATE_BINDING>;

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/**
 * Remove one chat route (`binding_delete` and `DELETE /api/relay/bindings/{id}`): on the
 * chat-connection manager the HTTP routes hold, else the one the agent tools were handed,
 * with the Activity row naming who the registry verified.
 *
 * @param deps - The registry's dependency bag.
 * @param input - The route's id.
 * @param context - Who the registry verified is calling.
 */
async function deleteChatRoute(
  deps: CapabilityDeps,
  input: { id: string },
  context: CapabilityHandlerContext
): Promise<unknown> {
  const manager = deps.relaySetupReadDeps?.adapterManager;
  const stores = manager
    ? {
        adapterManager: manager as never,
        bindingStore: manager.getBindingStore(),
        bindingRouter: manager.getBindingRouter(),
      }
    : (deps.operatorDeps ?? {});
  const caller = {
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
  };
  const handler = createBindingDeleteHandler(stores, caller, deps.recordChatRouteRemoved);
  return unwrapMcpEnvelope(await handler(input));
}

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw
 * its refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 * @param context - Who the registry verified is calling, and from which session.
 */
async function runTool(
  deps: CapabilityDeps,
  name: ToolName,
  input: unknown,
  context: CapabilityHandlerContext
): Promise<unknown> {
  // Removing a chat route reads the chat-connection manager, not the agent tool deps, so its
  // HTTP door answers wherever the manager runs, as its hand route did (DOR-4978).
  if (name === DELETE_BINDING) return deleteChatRoute(deps, input as { id: string }, context);
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const args = input as never;
  switch (name) {
    case LIST_ENDPOINTS:
      return unwrapMcpEnvelope(await createRelayListEndpointsHandler(tools)());
    case NOTIFY_USER: {
      // The verified agent's home and the session's folder, from the registry, never the input.
      const identity = senderIdentityOf(tools, context.identity?.agentPath, context.cwd);
      const sessionId = context.sessionId;
      const handler = createRelayNotifyUserHandler(tools, {
        ...identity,
        sessionId: () => sessionId,
        ...(context.identity?.agentPath ? { agentPath: context.identity.agentPath } : {}),
      });
      return unwrapMcpEnvelope(await handler(args));
    }
    case LIST_BINDINGS:
      return unwrapMcpEnvelope(await createBindingListHandler(tools)());
    case LIST_BINDING_CHATS:
      return unwrapMcpEnvelope(await createBindingListSessionsHandler(tools)(args));
  }
}

/** Both MCP servers, or Claude Code's in-session server only. */
const BOTH = ['in-session' as const, 'external' as const];
const IN_SESSION_ONLY = ['in-session' as const];

/**
 * The MCP surface each shares: its old name, its servers, its old input rules.
 *
 * @param toolName - The tool's MCP name.
 * @param servers - Which MCP servers list it.
 * @param annotations - Its old idempotent and destructive hints.
 */
function surfaceOf(
  toolName: AnyToolName,
  servers: typeof BOTH | typeof IN_SESSION_ONLY,
  annotations: { idempotentHint?: boolean; destructiveHint?: true } = {}
) {
  return {
    toolName,
    servers,
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations,
  };
}

const RELAY = ['relay'] as const;
const CHAT_CONNECTIONS = ['chat-connections'] as const;

/** The relay messaging and chat route tools agents call, on the MCP servers above. */
export const relayMessageAgentToolsDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [
    defineCapability({
      id: 'relay.list_endpoints',
      gateActionId: 'relay_list_endpoints',
      title: 'List message endpoints',
      description: LIST_ENDPOINTS_DESCRIPTION,
      tier: 'observe',
      area: 'messages',
      auditAction: 'mcp.relay_list_endpoints',
      requires: RELAY,
      input: z.object({}),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf(LIST_ENDPOINTS, BOTH, { idempotentHint: true }) },
      invoke: (deps, input, context) => runTool(deps, LIST_ENDPOINTS, input, context),
    }),
    defineCapability({
      id: 'relay.notify_user',
      gateActionId: 'relay_notify_user',
      title: 'Send the person a message',
      description: NOTIFY_USER_DESCRIPTION,
      tier: 'act',
      area: 'messages',
      // The card names the chat a marked turn's message was checked against: a yes covers it alone.
      approvalView: (input, sessionId) => {
        const chat = checkedNotifyTargetLabel(input, sessionId);
        return { ...(input as Record<string, unknown>), ...(chat ? { chat } : {}) };
      },
      approvalDisplayFields: ['channel', 'message', 'chat'],
      // And the approval is bound to that chat, so a yes for one never sends to another: a retry
      // whose check finds another chat gets a fresh card (spec `fewer-asks` §8.2.1).
      approvalSubject: { field: 'chat', kind: 'chat' },
      describeApprovalSubject: async (deps, input) => {
        const target = checkedCallTarget(input);
        if (!target) return undefined;
        const adapter = deps.operatorDeps?.bindingStore
          ?.getAll()
          .find((binding) => binding.id === target.bindingId)?.adapterId;
        const label = adapter ? `${adapter} chat ${target.chatId}` : `chat ${target.chatId}`;
        return { label, id: `${target.bindingId}:${target.chatId}` };
      },
      auditAction: 'mcp.relay_notify_user',
      // It delivers on a bound chat, or the person's DorkOS direct message: both need the two.
      requires: ['relay', 'chat-connections'],
      input: z.object(NOTIFY_USER_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf(NOTIFY_USER, IN_SESSION_ONLY) },
      invoke: (deps, input, context) => runTool(deps, NOTIFY_USER, input, context),
    }),
    defineCapability({
      id: 'relay.list_bindings',
      gateActionId: 'binding_list',
      title: 'List chat routes',
      description: BINDING_LIST_DESCRIPTION,
      tier: 'observe',
      area: 'connections',
      auditAction: 'mcp.binding_list',
      requires: CHAT_CONNECTIONS,
      input: z.object({}),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf(LIST_BINDINGS, BOTH, { idempotentHint: true }) },
      invoke: (deps, input, context) => runTool(deps, LIST_BINDINGS, input, context),
    }),
    defineCapability({
      id: 'relay.create_binding',
      gateActionId: 'binding_create',
      title: 'Create a chat route',
      description: BINDING_CREATE_DESCRIPTION,
      tier: 'act',
      area: 'connections',
      // The card names the connection and the chat as such, not as bare ids (the capability
      // conformance rule for an opaque id; the hand row showed `adapterId` and `chatId`).
      approvalView: (input) => {
        const { adapterId, agentId, chatId } = input as Record<string, unknown>;
        return { connection: adapterId, agentId, chat: chatId };
      },
      approvalDisplayFields: ['connection', 'agentId', 'chat'],
      approvalSubject: { field: 'agentId', kind: 'agent' },
      auditAction: 'mcp.binding_create',
      requires: CHAT_CONNECTIONS,
      input: z.object(BINDING_CREATE_INPUT),
      output: z.object({ binding: AdapterBindingSchema }),
      httpErrors: {
        400: { description: '`invalid_request`: an unknown connection or agent.' },
        403: {
          description: `\`chat_route_widens\`: the new route widens; send it to ${WIDEN_PATH}.`,
        },
        409: {
          description: '`chat_already_bound`: another agent answers that chat (with `conflict`).',
        },
        503: { description: '`temporarily_unavailable`: chat routes are still starting.' },
      },
      surfaces: {
        mcp: surfaceOf(CREATE_BINDING, BOTH),
        // The app's own door onto the same act, under the same gate (A1 ruling R6): no twin.
        // Only a route no wider than a new one's defaults; a wider one is refused whole.
        http: { method: 'post', path: '/api/relay/bindings', success: 201 },
      },
      // Adding one is the same act on both doors: `POST /api/relay/bindings` and `binding_create`.
      invoke: (deps, input, context) =>
        createChatRoute(
          chatRouteWriteDeps(deps),
          input as CreateBindingRequest,
          chatRouteCallerOf(context),
          false
        ),
    }),
    defineCapability({
      id: 'relay.delete_binding',
      gateActionId: 'binding_delete',
      title: 'Remove a chat route',
      description: BINDING_DELETE_DESCRIPTION,
      // Settings, not content: a route the app can put back in under a minute, and no
      // messages are lost with it. An MCP client is still told it is destructive.
      tier: 'act',
      area: 'connections',
      // The card names the chat route as such, not as a bare `id` (as above).
      approvalView: (input) => ({ route: (input as { id?: unknown }).id }),
      approvalDisplayFields: ['route'],
      auditAction: 'mcp.binding_delete',
      requires: CHAT_CONNECTIONS,
      input: z.object(BINDING_DELETE_INPUT),
      output: z.unknown(),
      surfaces: {
        mcp: surfaceOf(DELETE_BINDING, BOTH, { idempotentHint: true, destructiveHint: true }),
        // The app's own door onto the same act, under the same gate (A1 ruling R6): no twin.
        http: { method: 'delete', path: '/api/relay/bindings/{id}' },
      },
      invoke: (deps, input, context) => runTool(deps, DELETE_BINDING, input, context),
    }),
    defineCapability({
      id: 'relay.list_binding_chats',
      gateActionId: 'binding_list_sessions',
      title: 'List active chats',
      description: BINDING_LIST_SESSIONS_DESCRIPTION,
      tier: 'observe',
      area: 'connections',
      auditAction: 'mcp.binding_list_sessions',
      requires: CHAT_CONNECTIONS,
      input: z.object(BINDING_LIST_SESSIONS_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf(LIST_BINDING_CHATS, IN_SESSION_ONLY) },
      invoke: (deps, input, context) => runTool(deps, LIST_BINDING_CHATS, input, context),
    }),
  ],
};
