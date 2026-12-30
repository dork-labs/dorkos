/**
 * Adding, changing and moving a chat route: the one implementation both chat
 * route doors run (DOR-4978, A1 ruling R6). `relay.create_binding` and
 * `relay.update_binding` call it with widening refused; `relay.widen_binding`
 * calls it once the owner confirmed. The steps, checks and sentences are the
 * hand routes' own (`routes/relay-adapters.ts` before this change).
 *
 * Every refusal is a `CapabilityToolError` with a code from
 * `chat-route-words.ts`, never an error's own text.
 *
 * @module services/relay/chat-routes/chat-route-writes
 */
import {
  CreateBindingRequestSchema,
  bridgeAllowsChatId,
  type AdapterBinding,
  type CreateBindingRequest,
  type UpdateBindingRequest,
} from '@dorkos/shared/relay-schemas';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import { logger } from '../../../lib/logger.js';
import { createWidens } from '../../../lib/relay/chat-route-widening.js';
import type { AdapterManager } from '../adapter-manager.js';
import { BindingChangedError, BindingConflictError, type BindingUpdate } from '../binding-store.js';
import { broadcastBindingsChanged } from '../relay-sse-events.js';
import { bridgeChatTypeForBinding } from './bridge-chat-type.js';

/** What the writes read: the chat-connection manager the hand routes held. */
export type ChatRouteManager = Pick<
  AdapterManager,
  'getBindingStore' | 'getAdapter' | 'getMeshCore' | 'getBindingRouter' | 'getBridgeLifecycle'
>;

/** Who made a change, as the registry verified the call. */
export interface ChatRouteCaller {
  /** The agent the registry verified, if any. */
  readonly identity?: AgentIdentity;
  /** Whether the call presented an agent token at all, verified or not. */
  readonly agentIdentityPresented?: boolean;
}

/** One change to a chat route, for the Activity feed. */
export interface ChatRouteChange {
  readonly kind: 'created' | 'updated' | 'moved';
  readonly binding: AdapterBinding;
  /** The connection's name, or its id. */
  readonly adapterName: string;
}

/** Records a chat route change in the Activity feed, naming who made it. */
export type ChatRouteChangeRecorder = (
  change: ChatRouteChange,
  caller: ChatRouteCaller
) => Promise<void>;

/** What a write needs: the manager, and where its Activity row goes. */
export interface ChatRouteWriteDeps {
  readonly manager: ChatRouteManager;
  readonly record?: ChatRouteChangeRecorder;
}

/** What must still hold of the stored route for a change to land. */
export type ChatRouteGuard = (current: AdapterBinding) => boolean;

/**
 * Refuse with a code from the fixed table.
 *
 * @param code - The tool code.
 * @param extra - Fields an agent reads beside it over MCP.
 */
export function refuseChatRoute(code: string, extra: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error: code, ...extra });
}

/** The route store, or the hand route's `503` while it starts. */
function storeOf(manager: ChatRouteManager) {
  const store = manager.getBindingStore();
  if (!store) refuseChatRoute('RELAY_CHAT_ROUTES_STARTING');
  return store;
}

/** A connection's name, or its id. */
function adapterNameOf(manager: ChatRouteManager, adapterId: string): string {
  const info = manager.getAdapter(adapterId);
  return info?.config.label || info?.config.id || adapterId;
}

/** Refuse an agent the agent registry doesn't know, where it runs. */
function refuseUnknownAgent(manager: ChatRouteManager, agentId: string): void {
  const mesh = manager.getMeshCore();
  if (mesh && agentId && !mesh.getProjectPath(agentId)) {
    refuseChatRoute('RELAY_CHAT_ROUTE_AGENT_UNKNOWN');
  }
}

/**
 * Refuse a chat kind no message arrives as: every one is a direct message or a
 * group's. A stored route keeps the kind it has, so sending that back is fine.
 */
function refuseUnusedKind(asked: AdapterBinding['channelType'] | null, stored?: string): void {
  if (asked && asked !== 'dm' && asked !== 'group' && asked !== stored) {
    refuseChatRoute('RELAY_CHAT_ROUTE_KIND');
  }
}

/** "One chat, one agent": the route that holds the chat, so the app can offer a move. */
function chatTaken(err: BindingConflictError): never {
  refuseChatRoute('CHAT_ALREADY_BOUND', {
    conflict: {
      bindingId: err.conflict.id,
      agentId: err.conflict.agentId,
      label: err.conflict.label,
    },
  });
}

/** Tell other windows, and record the change. */
async function announce(
  deps: ChatRouteWriteDeps,
  kind: ChatRouteChange['kind'],
  binding: AdapterBinding,
  caller: ChatRouteCaller
): Promise<void> {
  // A freshness signal, so other windows re-read their chat routes.
  broadcastBindingsChanged();
  if (!deps.record) return;
  await deps.record(
    { kind, binding, adapterName: adapterNameOf(deps.manager, binding.adapterId) },
    caller
  );
}

/**
 * Add a chat route.
 *
 * @param deps - The manager and the Activity recorder.
 * @param request - The new route as asked for.
 * @param caller - Who is adding it.
 * @param widening - Whether this door may add a route that widens (`relay.widen_binding`).
 * @returns The route.
 */
export async function createChatRoute(
  deps: ChatRouteWriteDeps,
  request: CreateBindingRequest,
  caller: ChatRouteCaller,
  widening: boolean
): Promise<{ binding: AdapterBinding }> {
  const { manager } = deps;
  const bindingStore = storeOf(manager);
  const parsed = CreateBindingRequestSchema.safeParse(request);
  if (!parsed.success) throw parsed.error;
  refuseUnusedKind(parsed.data.channelType);
  const widens = createWidens(parsed.data);
  if (!widening && widens.length > 0) refuseChatRoute('RELAY_CHAT_ROUTE_WIDENS', { widens });
  if (!manager.getAdapter(parsed.data.adapterId)) {
    refuseChatRoute('RELAY_CHAT_ROUTE_CONNECTION_UNKNOWN');
  }
  refuseUnknownAgent(manager, parsed.data.agentId);
  let binding: AdapterBinding;
  try {
    binding = await bindingStore.create(parsed.data);
  } catch (err) {
    if (err instanceof BindingConflictError) chatTaken(err);
    logger.error('[relay] creating a chat route failed', { err });
    refuseChatRoute('RELAY_CHAT_ROUTE_ADD_FAILED');
  }
  await announce(deps, 'created', binding, caller);
  return { binding };
}

/**
 * Point a chat route at another agent, clearing its chats kept under the old
 * one so the next message starts fresh (connection-scoping spec §Part 2).
 *
 * @param deps - The manager and the Activity recorder.
 * @param id - The route's id.
 * @param agentId - The agent it moves to.
 * @param caller - Who is moving it.
 * @param guard - What must still hold of the stored route, checked with nothing awaited before the move.
 * @returns The moved route.
 */
export async function moveChatRoute(
  deps: ChatRouteWriteDeps,
  id: string,
  agentId: string,
  caller: ChatRouteCaller,
  guard?: ChatRouteGuard
): Promise<{ binding: AdapterBinding }> {
  const { manager } = deps;
  const store = storeOf(manager);
  refuseUnknownAgent(manager, agentId);
  const current = store.getById(id);
  if (current && guard && !guard(current)) refuseChatRoute('RELAY_CHAT_ROUTE_CHANGED');
  const moved = await store.moveToAgent(id, agentId);
  if (!moved) refuseChatRoute('RELAY_CHAT_ROUTE_NOT_FOUND');
  await manager.getBindingRouter()?.clearSessionsForBinding(moved.id);
  await announce(deps, 'moved', moved, caller);
  return { binding: moved };
}

/**
 * The change as the store takes it: `null` clears a chat filter, an absent
 * field leaves the stored one, and `roomId` keeps `null`, its stored value.
 */
function storeUpdates(change: UpdateBindingRequest): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(change)) {
    if (value !== undefined) {
      updates[key] = key === 'roomId' ? value : value === null ? undefined : value;
    }
  }
  return updates;
}

/** A bridge or unbridge's own refusal: its code when it carries one, else a fixed failure. */
function bridgeRefused(err: unknown): never {
  if (err instanceof CapabilityToolError) throw err;
  const code = (err as { code?: unknown } | null)?.code;
  logger.info('[relay] turning a chat route into a channel was refused', { err });
  refuseChatRoute(typeof code === 'string' ? code : 'RELAY_CHAT_ROUTE_BRIDGE_FAILED');
}

/**
 * Change a chat route.
 *
 * Turning `bridge` on or off is not a plain field write: on mints the channel
 * and adopts any live chat before setting `bridge`/`roomId`, off archives the
 * room first (spec §3.1–§3.5). That is the bridge lifecycle's job, so a bridge
 * change goes through it, and `bridge`/`roomId` are never written from the
 * change directly.
 *
 * @param deps - The manager and the Activity recorder.
 * @param id - The route's id.
 * @param change - The fields to change.
 * @param caller - Who is changing it.
 * @param guard - What must still hold of the stored route when the change lands.
 * @returns The changed route.
 */
export async function updateChatRoute(
  deps: ChatRouteWriteDeps,
  id: string,
  change: UpdateBindingRequest,
  caller: ChatRouteCaller,
  guard?: ChatRouteGuard
): Promise<{ binding: AdapterBinding }> {
  const { manager } = deps;
  const store = storeOf(manager);
  // `bridge: 'room'` needs one chat, judged on the MERGED state: a change is partial.
  const existing = store.getById(id);
  if (existing) {
    refuseUnusedKind(change.channelType, existing.channelType);
    const chatId = change.chatId !== undefined ? change.chatId : existing.chatId;
    if (!bridgeAllowsChatId({ bridge: change.bridge ?? existing.bridge, chatId })) {
      refuseChatRoute('RELAY_CHAT_ROUTE_NEEDS_ONE_CHAT');
    }
  }
  const lifecycle = manager.getBridgeLifecycle?.();
  const bridgingOn =
    !!lifecycle && !!existing && change.bridge === 'room' && existing.bridge !== 'room';
  const bridgingOff =
    !!lifecycle && !!existing && change.bridge === 'off' && existing.bridge === 'room';
  const updates = storeUpdates(change);
  // The lifecycle owns `bridge`/`roomId` on a transition; never both, and never by hand.
  if (bridgingOn || bridgingOff) {
    delete updates.bridge;
    delete updates.roomId;
  }
  const write = async (expect?: ChatRouteGuard) => {
    try {
      return await store.update(id, updates as BindingUpdate, expect);
    } catch (err) {
      if (err instanceof BindingChangedError) refuseChatRoute('RELAY_CHAT_ROUTE_CHANGED');
      if (err instanceof BindingConflictError) chatTaken(err);
      // The store re-checks the merged route on its own; a drift lands here, not as a 500.
      logger.info('[relay] a chat route change was refused', { err });
      refuseChatRoute('RELAY_CHAT_ROUTE_DOES_NOT_FIT');
    }
  };
  let updated: AdapterBinding | undefined;
  if (bridgingOn && existing && lifecycle) {
    if (guard && !guard(existing)) refuseChatRoute('RELAY_CHAT_ROUTE_CHANGED');
    const chatId = existing.chatId;
    if (!chatId) refuseChatRoute('RELAY_CHAT_ROUTE_NEEDS_ONE_CHAT');
    // What it bridges as, from its recorded platform type (DOR-907), before anything changes.
    const typed = bridgeChatTypeForBinding(existing.platformChatType, existing.channelType);
    if ('refusal' in typed) refuseChatRoute(typed.code.toUpperCase());
    const agentPath = manager.getMeshCore()?.getProjectPath(existing.agentId);
    if (!agentPath) refuseChatRoute('RELAY_CHAT_ROUTE_AGENT_UNKNOWN');
    try {
      await lifecycle.bridge({
        adapterId: existing.adapterId,
        chatId,
        bindingId: existing.id,
        agentId: existing.agentId,
        chatType: typed.chatType,
        channelType: typed.channelType,
        title: existing.label || chatId,
        agentPath,
      });
    } catch (err) {
      bridgeRefused(err);
    }
    // The lifecycle set `bridge`/`roomId`; the change's other fields go on top, and only
    // while the route is still the one judged, apart from what the bridge itself set.
    const sinceBridge: ChatRouteGuard | undefined =
      guard &&
      ((current) =>
        guard({
          ...current,
          bridge: existing.bridge,
          roomId: existing.roomId,
          updatedAt: existing.updatedAt,
        }));
    // A widening change is never applied in part: when the route moved while its channel was
    // being made, the channel is turned back off before the refusal goes out.
    if (Object.keys(updates).length > 0) {
      try {
        await write(sinceBridge);
      } catch (err) {
        await lifecycle.unbridge(existing.id, { requested: true });
        throw err;
      }
    }
    updated = store.getById(existing.id);
  } else if (bridgingOff && existing && lifecycle) {
    // The route must still be the one judged before its room is archived.
    if (guard && !guard(existing)) refuseChatRoute('RELAY_CHAT_ROUTE_CHANGED');
    // A person or agent asked: while the owner account can't be read, the one named refusal.
    try {
      await lifecycle.unbridge(existing.id, { requested: true });
    } catch (err) {
      bridgeRefused(err);
    }
    if (Object.keys(updates).length > 0) await write(guard);
    updated = store.getById(existing.id);
  } else {
    updated = await write(guard);
  }
  if (!updated) refuseChatRoute('RELAY_CHAT_ROUTE_NOT_FOUND');
  await announce(deps, 'updated', updated, caller);
  return { binding: updated };
}
