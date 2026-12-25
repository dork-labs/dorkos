/**
 * The keys a direct send is saved under (spec `send-to-an-agent` §4.6): its
 * run's `start_key`, its word source's `source_ref`, and the hash a repeat is
 * recognised by. Pure.
 *
 * @module services/runs/sends/send-keys
 */
import { createHash } from 'node:crypto';

/** The word source kind of a direct send: a run's `source_ref` is `agent-send:<id>`. */
export const AGENT_SEND_SOURCE = 'agent-send';

/**
 * A direct send's run `start_key`: `send:<caller key>:<idempotency key>`. The
 * caller key leads, so two callers' idempotency keys never meet (§4.6).
 *
 * @param callerKey - The server-set caller key (§6.2), `<kind>:<id>`.
 * @param idempotencyKey - The caller's own key for the send.
 */
export function sendStartKey(callerKey: string, idempotencyKey: string): string {
  return `send:${callerKey}:${idempotencyKey}`;
}

/**
 * A direct send's run `source_ref`.
 *
 * @param sendId - The `agent_sends` row's id.
 */
export function sendSourceRef(sendId: string): string {
  return `${AGENT_SEND_SOURCE}:${sendId}`;
}

/** What a direct send's request is, as the caller sent it. */
export interface SendRequest {
  /** The agent the resolver found. */
  agentId: string;
  /** The raw words, before any rendering. */
  words: string;
  /** The conversation key as the caller sent it; absent when it sent none, never one a door made. */
  conversationKey?: string | undefined;
}

/**
 * The request hash (§4.6): lowercase hex SHA-256 over the canonical JSON of
 * the request, its keys in a fixed order. An absent conversation key stays
 * absent, so it never matches a request that sent one, even an empty one.
 *
 * @param request - The request as sent.
 */
export function sendRequestHash(request: SendRequest): string {
  const canonical = JSON.stringify({
    agentId: request.agentId,
    ...(request.conversationKey !== undefined ? { conversationKey: request.conversationKey } : {}),
    words: request.words,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
