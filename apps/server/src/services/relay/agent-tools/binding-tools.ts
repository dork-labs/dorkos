/**
 * The four chat route tools' handlers and words (`binding_list`,
 * `binding_create`, `binding_delete`, `binding_list_sessions`), as plain
 * functions the capabilities in `./relay-message-capabilities.ts` run (spec
 * `computer-side-starts-alone` §5.1, C9b). They left Claude Code's folder; the
 * session-visibility read comes through `AgentToolDeps.relayReach`, and with
 * nothing wired `binding_list_sessions` refuses.
 *
 * @module services/relay/agent-tools/binding-tools
 */
import { z } from 'zod';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import type { AuditReader } from '../../audit/visibility.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import { broadcastBindingsChanged } from '../relay-sse-events.js';
import { BINDING_NOT_FOUND, BINDINGS_STARTING } from '../setup-reads/relay-setup-words.js';

/**
 * Who reads a binding session's id: an agent this server cannot name, since
 * the tool runs in a session and is handed no identity. It sees ids open to
 * every agent and never a person's own chat (spec `audit-trail` §3.4).
 */
const UNNAMED_AGENT: AuditReader = { kind: 'agent', accountId: 'unidentified' };

/** Guard that returns an error response when BindingStore is not available. */
function requireBindingStore(deps: AgentToolDeps) {
  if (!deps.bindingStore) {
    return jsonContent({ error: 'Chat connections are off', code: 'BINDINGS_DISABLED' }, true);
  }
  return null;
}

/** List all adapter-to-agent bindings. */
export function createBindingListHandler(deps: AgentToolDeps) {
  return async () => {
    const err = requireBindingStore(deps);
    if (err) return err;
    const bindings = deps.bindingStore!.getAll();
    return jsonContent({ bindings, count: bindings.length });
  };
}

/** Create a new adapter-to-agent binding. */
export function createBindingCreateHandler(deps: AgentToolDeps) {
  return async (args: {
    adapterId: string;
    agentId: string;
    sessionStrategy?: string;
    chatId?: string;
    channelType?: string;
    label?: string;
  }) => {
    const err = requireBindingStore(deps);
    if (err) return err;
    const reach = deps.relayReach;
    if (!reach) {
      return jsonContent(
        { error: 'The relay tools have nothing wired to reach.', code: 'RELAY_UNWIRED' },
        true
      );
    }
    const request = {
      adapterId: args.adapterId,
      agentId: args.agentId,
      sessionStrategy: (args.sessionStrategy ?? 'per-chat') as
        'per-chat' | 'per-user' | 'stateless',
      label: args.label ?? '',
      ...(args.chatId && { chatId: args.chatId }),
      ...(args.channelType && {
        channelType: args.channelType as 'dm' | 'group' | 'channel' | 'thread',
      }),
    };
    // Judged by the HTTP door's own rule (`bindingCreateRaises`). This input has no field
    // that raises, so today it never does; a create that did would need the owner's
    // confirm in the app, which no agent card stands in for, so it is refused.
    if (reach.bindingCreateRaises(request)) {
      return jsonContent(
        {
          error:
            'This chat route would start looser than a new route. A person sets that up in the app.',
          code: 'ROUTE_NEEDS_OWNER',
        },
        true
      );
    }
    try {
      const binding = await deps.bindingStore!.create(request);
      return jsonContent({ binding });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Create failed';
      return jsonContent({ error: message, code: 'BINDING_CREATE_FAILED' }, true);
    }
  };
}

/**
 * Who removed a chat route, for the Activity feed: the verified agent, a
 * token that did not verify, or the person (`readActivityActor`'s three answers).
 */
export interface BindingDeleteCaller {
  /** The agent the registry verified, if any. */
  readonly identity?: AgentIdentity;
  /** Whether the call presented an agent token at all, verified or not. */
  readonly agentIdentityPresented?: boolean;
}

/** Records a removed chat route in the Activity feed, naming who removed it. */
export type ChatRouteRemovedRecorder = (
  removed: { readonly id: string; readonly agentId: string; readonly adapterName: string },
  caller: BindingDeleteCaller
) => Promise<void>;

/** What removing a chat route reads: the chat-connection manager's stores. */
export type BindingDeleteDeps = Pick<
  AgentToolDeps,
  'bindingStore' | 'bindingRouter' | 'adapterManager'
>;

/**
 * Delete a chat route by id, as `DELETE /api/relay/bindings/{id}` and the
 * `binding_delete` tool both do (DOR-4978): its chats with no route left are
 * cleaned up, every open window is told, and the Activity feed names who did
 * it. An id that names no route is refused, never answered as done.
 *
 * @param deps - The stores to act on.
 * @param caller - Who is removing it, as the registry verified the call.
 * @param record - Writes the Activity row, where the server has a feed.
 */
export function createBindingDeleteHandler(
  deps: BindingDeleteDeps,
  caller: BindingDeleteCaller = {},
  record?: ChatRouteRemovedRecorder
) {
  return async (args: { id: string }) => {
    const store = deps.bindingStore;
    if (!store) {
      return jsonContent({ error: BINDINGS_STARTING, code: 'RELAY_CHAT_ROUTES_STARTING' }, true);
    }
    const binding = store.getById(args.id);
    if (!(await store.delete(args.id))) {
      return jsonContent({ error: BINDING_NOT_FOUND, code: 'RELAY_CHAT_ROUTE_NOT_FOUND' }, true);
    }
    await deps.bindingRouter?.cleanupOrphanedSessions(new Set(store.getAll().map((b) => b.id)));
    // A freshness signal, so other windows re-read their chat routes.
    broadcastBindingsChanged();
    if (record && binding) {
      const adapter = deps.adapterManager?.getAdapter(binding.adapterId);
      const adapterName = adapter?.config.label || adapter?.config.id || binding.adapterId;
      await record({ id: args.id, agentId: binding.agentId, adapterName }, caller);
    }
    // The HTTP door's answer, which the tool now gives too: one act, one answer.
    return jsonContent({ ok: true });
  };
}

/** List active session mappings from the binding router. */
export function createBindingListSessionsHandler(deps: AgentToolDeps) {
  return async (args: { bindingId?: string }) => {
    if (!deps.bindingRouter) {
      return jsonContent(
        { error: 'Binding router not available', code: 'BINDINGS_DISABLED' },
        true
      );
    }
    if (!deps.bindingStore) {
      return jsonContent({ error: 'Binding store not available', code: 'BINDINGS_DISABLED' }, true);
    }
    const reach = deps.relayReach;
    if (!reach) {
      return jsonContent(
        { error: 'The relay tools have nothing wired to reach.', code: 'RELAY_UNWIRED' },
        true
      );
    }

    const rawSessions = args.bindingId
      ? deps.bindingRouter.getSessionsByBinding(args.bindingId).map((s) => ({
          ...s,
          bindingId: args.bindingId!,
        }))
      : deps.bindingRouter.getAllSessions();

    const adapters = deps.adapterManager?.listAdapters() ?? [];
    // A chat bridged from a chat app is a person's own: its subject is enough
    // to message them, so the session id, a handle on their history, is left out.
    const readable = reach.readableSessionIds(
      UNNAMED_AGENT,
      rawSessions.map((s) => s.sessionId)
    );
    const adapterMap = new Map(adapters.map((a) => [a.config.id, a]));

    const sessions = rawSessions.map((s) => {
      const binding = deps.bindingStore!.getById(s.bindingId);
      const adapterId = binding?.adapterId ?? 'unknown';
      const adapter = adapterMap.get(adapterId);
      const adapterType = adapter?.config?.type ?? 'unknown';
      // A per-user session is keyed by a PERSON, not a chat, so the binding's
      // own chat is the only address that reaches the conversation. Reading the
      // key tail as a chat id (which this did) built a subject pointing at a
      // user id — a private message, or nothing at all.
      const chatId = s.scope === 'chat' ? s.chatId : binding?.chatId;
      return {
        bindingId: s.bindingId,
        adapterId,
        adapterType,
        scope: s.scope,
        chatId,
        ...(s.userId ? { userId: s.userId } : {}),
        ...(readable.has(s.sessionId) ? { sessionId: s.sessionId } : {}),
        lastActivityAt: s.lastActivityAt,
        subject: chatId ? `relay.human.${adapterType}.${adapterId}.${chatId}` : undefined,
      };
    });

    return jsonContent({ sessions, count: sessions.length });
  };
}

/** `binding_list`'s description, which the model reads. */
export const BINDING_LIST_DESCRIPTION = 'List all adapter-to-agent bindings.';

/** `binding_create`'s description, which the model reads. */
export const BINDING_CREATE_DESCRIPTION =
  'Create a new adapter-to-agent binding. Maps an external adapter to a specific agent directory.';

/** `binding_delete`'s description, which the model reads. */
export const BINDING_DELETE_DESCRIPTION =
  'Delete an adapter-to-agent binding by ID. An ID that names no binding is refused.';

/** `binding_list_sessions`' description, which the model reads. */
export const BINDING_LIST_SESSIONS_DESCRIPTION =
  "List active chat sessions for adapter-agent bindings. Returns active chats with pre-computed relay subjects for outbound messaging. Use this to discover what channels are available for sending messages. A person's own chat lists its subject but not its session id.";

/** `binding_create`'s input. */
export const BINDING_CREATE_INPUT = {
  adapterId: z.string().describe('ID of the adapter to bind'),
  agentId: z.string().describe('Agent ID to route messages to'),
  sessionStrategy: z
    .string()
    .optional()
    .describe('Session strategy: per-chat, per-user, or stateless (default per-chat)'),
  chatId: z.string().optional().describe('Optional chat ID for targeted routing'),
  channelType: z
    .string()
    .optional()
    .describe('Optional channel type filter: dm, group, channel, or thread'),
  label: z.string().optional().describe('Optional human-readable label for this binding'),
};

/** `binding_delete`'s input. */
export const BINDING_DELETE_INPUT = { id: z.string().describe('Binding UUID to delete') };

/** `binding_list_sessions`' input. */
export const BINDING_LIST_SESSIONS_INPUT = {
  bindingId: z
    .string()
    .optional()
    .describe('Optional binding ID to filter sessions. Omit to get all sessions.'),
};
