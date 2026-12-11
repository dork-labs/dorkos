/**
 * The chat a call comes from, read only from the verified agent token (DOR-5264, DOR-3040).
 *
 * The one rule both `work-graph.record-pr` and the `chat-turn` caller bar run, so the two
 * cannot drift apart. The chat is the one a live process holding the presented token runs
 * (`AgentIdentity.chatId`, `core/agent-identity/token-chats.ts`), and only that chat's own processes carry the
 * token. A session id or runtime principal the surface set beside it must agree with it, or
 * the call is refused rather than one of them picked. Nothing in a call's input is read.
 *
 * Refused: no identity (a person, a program key, an approval token alone), an inactive one,
 * a token that names no chat (minted before DOR-5264, after a restart, an evicted entry,
 * OpenCode and Doe, which mint none), a chat that is not mid-turn, and a chat whose agent is
 * not the token's. Mid-turn asks the run record for a live run first, and the chat's
 * projector (a turn open, or held on a person) only for a turn the run record does not hold
 * yet, so a script left in a background shell after its turn ended is refused. The chat is
 * resolved through recorded re-keys, so a re-keyed chat answers under its current id.
 *
 * It imports no domain but for a type, so the capability port (`capability-definition.ts`)
 * re-exports it for the domains that run it.
 *
 * @module services/core/capabilities/context/caller-chat
 */
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';

/** A chat's live run, as the run record holds it. */
export interface LiveRun {
  /** The Mesh id of the agent it runs for, or `null` when unrecorded. */
  agentId: string | null;
}

/** What the check reads from the rest of the server, all of it server-held and read at call time. */
export interface ChatTurnPorts {
  /** The Mesh id of the agent rooted at a path. */
  agentIdForPath(agentPath: string): string | undefined;
  /** The chat's current id, through recorded re-keys. */
  resolveChat(chatId: string): string;
  /** The chat's live run, or `undefined` when the run record holds none (or is not installed). */
  liveRun(chatId: string): LiveRun | undefined;
  /** Whether the chat's projector shows a turn open or held on a person. */
  projectorBusy(chatId: string): boolean;
  /** The agent home the chat belongs to, from server-held state. */
  chatAgentPath(chatId: string): Promise<string | undefined>;
}

/** What a call's surface verified about it. Only these fields are read. */
export interface CallerChatFacts {
  /** The agent identity the presented token resolved to, if any. */
  readonly identity?: AgentIdentity;
  /** The session the surface named, if any. It may only add a refusal. */
  readonly sessionId?: string;
  /** The server principal the surface set, if any. It may only add a refusal. */
  readonly serverPrincipal?: {
    readonly claims: { readonly kind: string; readonly canonicalSessionId?: string };
  };
}

/**
 * The calling chat, or why the call is not a chat's own turn. `ended` marks the one refusal
 * where everything else held: the token, its chat and its agent are right, and the chat is
 * simply not mid-turn any more.
 */
export type CallerChat =
  | { readonly ok: true; readonly chatId: string; readonly agentPath: string }
  | { readonly ok: false; readonly why: string; readonly ended?: true };

/**
 * The chat behind this call and the agent home it runs for, from server-held state only.
 *
 * @param ports - The server reads the check makes.
 * @param caller - What the surface verified about the call.
 * @returns The chat and agent home, or why the call is not a chat's own live turn.
 */
export async function callerChatOf(
  ports: ChatTurnPorts,
  caller: CallerChatFacts
): Promise<CallerChat> {
  const refuse = (why: string): CallerChat => ({ ok: false, why });
  const identity = caller.identity;
  if (!identity) return refuse('no agent token was presented.');
  if (identity.inactive) return refuse('this agent token is no longer active.');
  const bound = identity.chatId;
  if (!bound) return refuse('this agent token names no chat.');
  // Read, not trusted: a principal that names another chat only ever adds a
  // refusal, so its authenticity does not decide anything here.
  const claims = caller.serverPrincipal?.claims;
  const principalChat = claims?.kind === 'runtime' ? claims.canonicalSessionId : undefined;
  for (const other of [caller.sessionId, principalChat]) {
    if (other !== undefined && ports.resolveChat(other) !== ports.resolveChat(bound))
      return refuse('the call names a different chat than its token.');
  }
  const chatId = ports.resolveChat(bound);
  const agentId = ports.agentIdForPath(identity.agentPath);
  if (!agentId) return refuse('this agent is not registered.');
  // The run record first; a turn it does not hold yet (a task's, a relay's) only
  // through the chat's projector.
  const run = ports.liveRun(chatId);
  if (!run && !ports.projectorBusy(chatId)) {
    // Ended only when the chat is the token's own agent's: anything else, a failed read
    // included, stays the plain refusal every caller already gave.
    const own = await ports.chatAgentPath(chatId).then(
      (path) => path === identity.agentPath,
      () => false
    );
    return own
      ? { ok: false, why: 'the chat is not mid-turn.', ended: true }
      : refuse('the chat is not mid-turn.');
  }
  if (run && run.agentId !== agentId) return refuse("the chat's turn runs for another agent.");
  if ((await ports.chatAgentPath(chatId)) !== identity.agentPath)
    return refuse('the chat belongs to another agent.');
  return { ok: true, chatId, agentPath: identity.agentPath };
}
