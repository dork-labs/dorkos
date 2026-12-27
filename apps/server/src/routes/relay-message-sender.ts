/**
 * Who a relay message sent over HTTP is from, set by the server
 * (`POST /api/relay/messages`, DOR-5151).
 *
 * The caller is read with the sessions route's own rule ({@link sessionLauncherOf}),
 * so "the person" means the same thing on both routes:
 *
 * - **The person's own turn** sends from the address they name, and its
 *   payload may shape the turn as a bound chat's does.
 * - **An agent whose token verified** sends from its own address in the
 *   registry, or `relay.external.http` when the registry does not know it,
 *   and its message carries the limits its running turns hold
 *   ({@link launcherTurnCeiling}), exactly as a chat it starts there does.
 * - **Anyone else** sends from `relay.external.http`, held like that agent. Such
 *   a caller may not message an agent's address here
 *   ({@link outsideAgentSendRefusal}); a program uses `agent.send` for that.
 *
 * Only the person sends from a person's address: anyone else naming one is
 * refused, except a verified agent, which is sent from its own address. Only
 * the person and a verified agent may have the answer sent to a chat outside
 * DorkOS ({@link outsideReplyRefusal}). On either refusal, the app's window
 * without a session is asked for the password by the chain
 * (`http/person-session-refusal.ts`). A message that is not the person's never
 * shapes the turn it starts: its folder, agent, mode and word fields, the
 * reply format it asks for (`responseContext`, which reaches the receiving
 * turn's system prompt), and the display name and chat title a chat bridge
 * sets (`senderName`, `channelName`, the turn's `Sender:` and `Chat:` lines)
 * are dropped (DOR-5201). The limits field is the server's alone, so a
 * caller's copy of it is always dropped, and the server's own copy is sealed
 * for the sender it goes from (`sealTurnLimits`), so the turn can tell the two
 * apart. A message from `relay.external.http` always carries the outsider mark.
 * A message that starts a new chat carries, in that sealed copy, where the
 * server placed the chat (`relayNewChatPlace`, DOR-5209).
 *
 * @module routes/relay-message-sender
 */
import {
  AGENT_SUBJECT_PREFIX,
  CARRIED_TURN_LIMITS_FIELD,
  HTTP_RELAY_SENDER,
  requiresInitiateConsent,
  sealTurnLimits,
  TURN_SHAPING_PAYLOAD_FIELDS,
  type NewChatPlace,
} from '@dorkos/relay';
import type { RelaySendMessageRequest } from '@dorkos/shared/relay-schemas';
import type { RequestFacts } from '../http/request-facts.js';
import { launcherTurnCeiling, sessionLauncherOf } from './session-launcher.js';

/** Why a caller other than the person may not send from a person's address. */
const PERSON_SENDER_REFUSAL =
  "Only you can send from a person's address. Send from your own instead.";

/** Where a program is sent instead, when it messages an agent's address. */
const AGENT_SEND_POINTER = 'Send to an agent with POST /api/messages.';
/** Why a key, or a caller DorkOS cannot name, may not have an answer sent to an outside chat. */
const OUTSIDE_REPLY_REFUSAL =
  'Only you or one of your agents can have an answer sent to that chat. Use another reply address.';

/** Looks up the relay address of the agent at a home, when the registry knows it. */
export type AgentSubjectLookup = (agentPath: string) => string | undefined;

/** What the route sends: who from, and the payload. */
export interface RelayMessageSend {
  /** The sender the server sends it from. */
  from: string;
  /** The payload, as the server sends it. */
  payload: unknown;
}

/**
 * Payload fields only the person may set, beyond the turn-shaping ones: the
 * reply format the receiving turn is told to use, and who a chat bridge says
 * is talking and where.
 */
const NOT_THE_PERSONS_TO_NAME = ['responseContext', 'senderName', 'channelName'] as const;

/**
 * Why this caller may not send from this address, or `null` when it may: only
 * the person sends from a person's address, and a verified agent is sent from
 * its own instead, so only a caller DorkOS cannot name is refused.
 *
 * @param facts - The request's facts.
 * @param from - The sender the request names.
 */
export function personSenderRefusal(facts: RequestFacts, from: string): { detail: string } | null {
  const kind = sessionLauncherOf(facts).kind;
  // A program is not the person either (spec `send-to-an-agent` §6.2, DOR-5325).
  const named = (kind === 'unidentified' || kind === 'program') && from.startsWith('relay.human.');
  return named ? { detail: PERSON_SENDER_REFUSAL } : null;
}

/**
 * Why this caller may not name this reply address, or `null` when it may. An
 * agent's answer goes to the address its message named, as the agent's own
 * reply, so only the person and a verified agent may name a chat outside
 * DorkOS. A key is refused at every level.
 *
 * @param facts - The request's facts.
 * @param replyTo - The reply address the request names, if any.
 */
export function outsideReplyRefusal(
  facts: RequestFacts,
  replyTo: string | undefined
): { detail: string } | null {
  if (replyTo === undefined || !requiresInitiateConsent(replyTo)) return null;
  const { kind } = sessionLauncherOf(facts);
  return kind === 'person' || kind === 'agent' ? null : { detail: OUTSIDE_REPLY_REFUSAL };
}

/** Whether a value is a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Why a message to an agent's address is refused for this caller, or `null`
 * when it may go. A caller sent as `relay.external.http` (a program, or anyone
 * DorkOS cannot name) may not reach an agent here: it sends to an agent with
 * `agent.send`, which knows who is calling and keeps the reply (spec
 * `send-to-an-agent` §12.2). The person and a verified agent keep the route, and
 * so does a message to any other address.
 *
 * @param facts - The request's facts.
 * @param subject - The address the message is for.
 */
export function outsideAgentSendRefusal(
  facts: RequestFacts,
  subject: string
): { detail: string } | null {
  if (!subject.startsWith(AGENT_SUBJECT_PREFIX)) return null;
  const kind = sessionLauncherOf(facts).kind;
  return kind === 'person' || kind === 'agent' ? null : { detail: AGENT_SEND_POINTER };
}

/** A payload without the named fields; anything but an object is kept as it is. */
function without(payload: unknown, fields: readonly string[]): unknown {
  if (!isRecord(payload)) return payload;
  const kept = { ...payload };
  for (const field of fields) delete kept[field];
  return kept;
}

/** A non-object payload as words, so the limits it carries have somewhere to ride. */
function asObject(payload: unknown): Record<string, unknown> {
  if (isRecord(payload)) return payload;
  return { content: typeof payload === 'string' ? payload : (JSON.stringify(payload) ?? '') };
}

/**
 * Who this message is from, and what it carries, as the route sends it once
 * {@link personSenderRefusal} lets it through.
 *
 * @param facts - The request's facts.
 * @param data - The validated request body.
 * @param agentSubjectOf - The registry lookup for an agent's own address.
 * @param newChat - Where the server placed the new chat this message starts, if it starts one.
 */
export function relayMessageSender(
  facts: RequestFacts,
  data: Pick<RelaySendMessageRequest, 'from' | 'payload'>,
  agentSubjectOf?: AgentSubjectLookup,
  newChat?: NewChatPlace
): RelayMessageSend {
  const launcher = sessionLauncherOf(facts);
  if (launcher.kind === 'person') {
    return { from: data.from, payload: without(data.payload, [CARRIED_TURN_LIMITS_FIELD]) };
  }
  const from =
    (launcher.kind === 'agent' ? agentSubjectOf?.(launcher.agentPath) : undefined) ??
    HTTP_RELAY_SENDER;
  const payload = without(data.payload, [
    ...TURN_SHAPING_PAYLOAD_FIELDS,
    ...NOT_THE_PERSONS_TO_NAME,
    CARRIED_TURN_LIMITS_FIELD,
  ]);
  const limits = {
    ...launcherTurnCeiling(launcher, facts),
    // Spelled out, so a check that reads only the marks sees an outsider (DOR-5201).
    ...(from === HTTP_RELAY_SENDER ? { carriedMarks: { outsider: true as const } } : {}),
    ...(newChat !== undefined ? { newChat } : {}),
  };
  if (Object.keys(limits).length === 0) return { from, payload };
  const stamp = sealTurnLimits(from, limits);
  return { from, payload: { ...asObject(payload), [CARRIED_TURN_LIMITS_FIELD]: stamp } };
}
