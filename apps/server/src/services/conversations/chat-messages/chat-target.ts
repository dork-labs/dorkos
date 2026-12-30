/**
 * Where a `chat_send` goes, and which chats a chat may write into or stop
 * (spec `spin-off-chats` §4).
 *
 * `to` is tried as an agent first, through the one send resolver
 * (`lib/sends/send-target`): an agent id or a `dork:agent:`
 * reference sends to the DM chat the sending agent keeps with that agent. A
 * `dork:` name that is no agent is refused there. Otherwise it is a chat id, which must be
 * one this server bound and one a chat may write into
 * ({@link CHAT_SENDABLE_ORIGINS}). One exception: an answer to a message a
 * scheduled run or a beat sent ({@link CHAT_UNATTENDED_ORIGINS}) goes to the
 * asking agent's DM chat, since nothing may be written into the run itself.
 *
 * A spin-off's report also reaches a room's old chat that no room answers for
 * now ({@link takesReportsAsChat}), as it would any chat that started it.
 *
 * @module services/conversations/chat-messages/chat-target
 */
import type { MeshCore } from '@dorkos/mesh';
import { DORK_SCHEME } from '@dorkos/shared/dork-ref';
import {
  ADDRESSES_NOT_YET,
  resolveSendTarget,
  SEND_TO_AN_AGENT,
} from '../../../lib/sends/send-target.js';
import type { ChatMessageKind } from '@dorkos/shared/chat-messages';
import type { SessionFacts } from '../../extensions/agent-send/agent-send-defaults.js';
import { ChatMessageError } from './chat-message-error.js';
import type { ChatCaller } from './chat-message-service.js';
import type { ChatMessageStore } from './chat-message-store.js';
import { openingChatAgent } from './sending/direct-chat-opening.js';
import type { ChatTurnPort } from './sending/chat-turn-hand-over.js';

/**
 * The launch origins of chats another chat may write into or stop: a person's
 * own chat (started here or from the web), one an agent or an extension started, one a chat message opened,
 * and a carry-over or resume of one.
 *
 * Deny by default, as `ctx.agent.send` is. Left out on purpose: a room's
 * conversation (agents speak in rooms with `post_to_room`), a chat bridged
 * from Telegram or Slack (its replies go to people off this machine), a relay
 * DM, a connector event's chat, a schedule's run, a beat, and the test
 * harness. `null` is not in it: a chat bound before the column existed could
 * be any of those.
 */
export const CHAT_SENDABLE_ORIGINS: ReadonlySet<string> = new Set([
  'interactive',
  'session-relay',
  'agent-launch',
  'chat-message',
  'extension-start',
  'extension-message',
  'account-handoff',
  'account-resume',
]);

/**
 * The origins of a chat an agent runs on its own, with nobody watching: a
 * scheduled run and a heartbeat beat. Nothing may be written into one, but a
 * question one of them asked is still answered: the answer goes to the asking
 * agent's DM chat with the one answering, where that agent will see it.
 */
export const CHAT_UNATTENDED_ORIGINS: ReadonlySet<string> = new Set(['schedule', 'heartbeat']);

/** The refusal for an id no agent and no chat has. */
export function noSuchChat(): ChatMessageError {
  return new ChatMessageError('NOT_FOUND', 'There is no agent or chat with that id here.');
}

/** What is being sent: a chat's own message, or the server's report from a spin-off. */
export type ChatSendKind = Extract<ChatMessageKind, 'message' | 'report'>;

/**
 * Whether a chat that is no ordinary target still takes a spin-off's report as a chat message: a
 * chat a room started that no room answers for now. Its seat moved to a fresh session, or its
 * agent left the room, and the chat stays one a person can reopen (DOR-3753). A spin-off started
 * there reports to it as to any chat; a spin-off its seat started before a move still reports to
 * the seat, which the room routes before this is asked (`toRoomSeat`). Reports only: a report is
 * the server's own send, and no agent's `chat_send` or `chat_stop` reaches further.
 *
 * Only when the rooms are wired (`roomsWired`): before that, an unbound answer is not known to
 * mean no room answers for the chat, and a seat must never take a report as a chat message.
 * A removed community room's old chats take reports too, by decision: the turn runs under the
 * spin-off's marks, and the room it could speak to is gone.
 *
 * @param facts - The target's binding, origin and room standing.
 * @param kind - What is being sent.
 * @internal Exported for testing.
 */
export function takesReportsAsChat(
  facts: Pick<SessionFacts, 'bound' | 'roomBound' | 'launchOrigin' | 'roomsWired'>,
  kind: ChatSendKind
): boolean {
  return (
    kind === 'report' &&
    facts.bound &&
    facts.roomsWired === true &&
    !facts.roomBound &&
    facts.launchOrigin === 'room'
  );
}

/** Where a send is going, once resolved. */
export interface ChatTarget {
  /** The chat, or null when an agent's DM chat is not open yet. */
  sessionId: string | null;
  /** Set when the target is an agent. */
  agent?: { id: string; path: string };
  /** The id a new DM chat is opened under, minted before the send. */
  newSessionId?: string;
  /**
   * Set when the send answers a message from a scheduled run or a beat, so it
   * goes to the asking agent's DM chat instead: the message it answers.
   */
  redirectedReplyTo?: string;
}

/** What resolving a target reads. */
export interface ChatTargetDeps {
  /** The store. */
  store: ChatMessageStore;
  /** Mesh, when running. */
  meshCore: () => Pick<MeshCore, 'get' | 'getProjectPath'> | undefined;
  /** What DorkOS knows about a chat. */
  describeSession: (sessionId: string) => Promise<SessionFacts>;
  /** The id a chat is known by now, whichever id it was named by. */
  canonicalId: (sessionId: string) => Promise<string>;
  /** The turn port, which says whether a new direct chat still waits to open (DOR-5512). */
  turns?: ChatTurnPort;
}

/**
 * The chat message a send answers: the one named, when it was sent to the
 * calling chat by the target; else the newest unanswered one the target sent
 * the calling chat.
 *
 * @param store - The store.
 * @param caller - The calling chat.
 * @param targetSessionId - The chat it is sending to, when one exists.
 * @param replyTo - The message named, when one was.
 * @throws ChatMessageError when the named message was not sent to this chat.
 */
export function replyTargetOf(
  store: ChatMessageStore,
  caller: ChatCaller,
  targetSessionId: string | null,
  replyTo: string | undefined
): string | null {
  if (replyTo !== undefined) {
    const row = store.get(replyTo);
    if (!row || row.toSessionId !== caller.sessionId) {
      throw new ChatMessageError(
        'NOT_FOUND',
        'replyTo must be the id of a message another chat sent this one.'
      );
    }
    return row.id;
  }
  if (targetSessionId === null) return null;
  return store.latestUnanswered(targetSessionId, caller.sessionId)?.id ?? null;
}

/**
 * Where a send is going, or the refusal that says why it cannot go.
 *
 * @param deps - What it reads.
 * @param caller - The calling chat.
 * @param to - A chat id, an agent id, or a `dork:agent:` reference.
 * @param replyTo - The message the send answers, when named.
 * @param kind - What is being sent; a report also reaches {@link takesReportsAsChat}.
 * @throws ChatMessageError when the target cannot take the message.
 */
export async function resolveChatTarget(
  deps: ChatTargetDeps,
  caller: ChatCaller,
  to: string,
  replyTo: string | undefined,
  kind: ChatSendKind = 'message'
): Promise<ChatTarget> {
  const mesh = deps.meshCore();
  const agent = await agentNamed(mesh, to);
  if (agent) return agentTarget(deps, caller, agent);
  if (to === caller.sessionId || (await sameChat(deps, to, caller.sessionId))) {
    throw new ChatMessageError(
      'SELF',
      'That is your own chat. Send to another chat or agent, or just keep working.'
    );
  }
  try {
    await assertChatSendable(deps, to, mesh !== undefined, kind);
  } catch (err) {
    // A new direct chat that waits to open takes the message too, behind its first (DOR-5512).
    const opening = isNotFound(err) ? openingChatAgent(deps, to) : undefined;
    if (opening) return { sessionId: to, agent: opening };
    const redirected = await unattendedReplyTarget(deps, caller, to, replyTo);
    if (redirected) return redirected;
    throw err;
  }
  return { sessionId: to };
}

/**
 * The agent `to` names, through the shared resolver, with the folder its DM chat opens in;
 * null for a bare string no agent has, which is then read as a chat id. A `dork:` name that
 * resolves to no agent here is refused: no chat id starts with the scheme.
 * `chat.send` between agents is not a direct send, so no send policy is asked (spec
 * `send-to-an-agent` §10.1).
 */
async function agentNamed(
  mesh: Pick<MeshCore, 'get' | 'getProjectPath'> | undefined,
  to: string
): Promise<{ id: string; path: string } | null> {
  const found = mesh ? await resolveSendTarget({ agentRecord: (id) => mesh.get(id) }, to) : null;
  if (found?.ok) {
    const path = mesh?.getProjectPath(found.agentId);
    if (path) return { id: found.agentId, path };
  }
  if (!to.startsWith(DORK_SCHEME)) return null;
  if (!mesh) {
    throw new ChatMessageError('UNAVAILABLE', 'Agents aren’t loaded yet. Try again in a moment.');
  }
  if (found && !found.ok && found.reason === 'not-an-agent') {
    throw new ChatMessageError('INVALID_INPUT', `${SEND_TO_AN_AGENT} Pass a chat by its id.`);
  }
  if (found && !found.ok && found.reason === 'address-unsupported') {
    throw new ChatMessageError('INVALID_INPUT', ADDRESSES_NOT_YET);
  }
  throw new ChatMessageError('NOT_FOUND', 'There is no agent with that name here.');
}

/**
 * The DM chat the calling agent keeps with an agent, or a new one. A kept chat
 * that stays on a computer the agent has left is replaced by a new one (W18).
 * One that is not open yet, because its first message still waits to start it,
 * takes the message too: one conversation stays one chat (DOR-5512).
 */
async function agentTarget(
  deps: ChatTargetDeps,
  caller: ChatCaller,
  agent: { id: string; path: string }
): Promise<ChatTarget> {
  const kept = deps.store.dmChat(caller.agentPath, agent.id);
  if (kept && kept !== caller.sessionId && !deps.turns?.staysOn?.(kept)) {
    const facts = await deps.describeSession(kept);
    if (facts.bound && facts.agentPath === agent.path && !facts.roomBound) {
      return { sessionId: kept, agent };
    }
    if (!facts.bound && openingChatAgent(deps, kept)?.id === agent.id) {
      return { sessionId: kept, agent };
    }
  }
  return { sessionId: null, agent };
}

/** Whether a refusal says the chat is not bound here (Mesh running). */
function isNotFound(err: unknown): boolean {
  return err instanceof ChatMessageError && err.code === 'NOT_FOUND';
}

/**
 * Where an answer to a scheduled run or a beat goes: the asking agent's DM
 * chat with the one answering, which a send to that agent's id reaches anyway,
 * so nothing new becomes reachable. Only an answer: the message named by
 * `replyTo`, else the newest unanswered one, must have come from that chat to
 * this one. Null when this is not such an answer.
 */
async function unattendedReplyTarget(
  deps: ChatTargetDeps,
  caller: ChatCaller,
  to: string,
  replyTo: string | undefined
): Promise<ChatTarget | null> {
  const facts = await deps.describeSession(to);
  if (!facts.bound || facts.roomBound || !CHAT_UNATTENDED_ORIGINS.has(facts.launchOrigin ?? '')) {
    return null;
  }
  const asked =
    replyTo !== undefined
      ? deps.store.get(replyTo)
      : deps.store.latestUnanswered(to, caller.sessionId);
  if (!asked || asked.fromSessionId !== to || asked.toSessionId !== caller.sessionId) return null;
  const agentPath = asked.fromAgentId
    ? deps.meshCore()?.getProjectPath(asked.fromAgentId)
    : undefined;
  if (!asked.fromAgentId || !agentPath || agentPath !== asked.fromAgentPath) return null;
  const target = await agentTarget(deps, caller, { id: asked.fromAgentId, path: agentPath });
  return { ...target, redirectedReplyTo: asked.id };
}

/**
 * Whether these facts admit an ordinary chat message, without resolving or changing a target.
 *
 * @param facts - The target's binding, origin and room standing.
 */
export function isChatSendable(
  facts: Pick<SessionFacts, 'bound' | 'roomBound' | 'launchOrigin'>
): boolean {
  return (
    facts.bound &&
    !facts.roomBound &&
    facts.launchOrigin !== null &&
    CHAT_SENDABLE_ORIGINS.has(facts.launchOrigin)
  );
}

/**
 * Refuse a chat id a chat may not write into or stop.
 *
 * @param deps - What it reads.
 * @param sessionId - The chat.
 * @param meshUp - Whether Mesh is running, so an unknown id is not just early.
 * @param kind - What is being sent; a report also reaches {@link takesReportsAsChat}.
 * @throws ChatMessageError when the chat cannot take messages.
 */
export async function assertChatSendable(
  deps: Pick<ChatTargetDeps, 'describeSession'>,
  sessionId: string,
  meshUp: boolean,
  kind: ChatSendKind = 'message'
): Promise<SessionFacts> {
  const facts = await deps.describeSession(sessionId);
  if (!facts.bound) {
    if (!meshUp) {
      throw new ChatMessageError('UNAVAILABLE', 'Agents aren’t loaded yet. Try again in a moment.');
    }
    throw noSuchChat();
  }
  if (!isChatSendable(facts) && !takesReportsAsChat(facts, kind)) {
    throw new ChatMessageError(
      'NOT_ALLOWED',
      'That chat belongs to a room, a Telegram or Slack chat, or a scheduled run. Post in the ' +
        'room with post_to_room instead, send to the agent’s id, or pick another chat. To ' +
        'answer a scheduled run’s message, pass its id as replyTo.'
    );
  }
  return facts;
}

/**
 * Whether two ids name the same chat (a request id and its canonical one).
 *
 * @param deps - What it reads.
 * @param a - One id.
 * @param b - The other.
 */
export async function sameChat(
  deps: Pick<ChatTargetDeps, 'canonicalId'>,
  a: string,
  b: string
): Promise<boolean> {
  const [ca, cb] = await Promise.all([
    deps.canonicalId(a).catch(() => a),
    deps.canonicalId(b).catch(() => b),
  ]);
  return ca === cb;
}
