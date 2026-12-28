/**
 * How `agent.send`, `runs.get` and `runs.halt` refuse (spec `send-to-an-agent`
 * §4.4, §15.3): each a tool code an agent would read over MCP, and the problem
 * code and fixed sentence the HTTP doors answer with
 * (`routes/capability-refusals.ts`). No sentence carries anything from the
 * request, so a refusal tells a caller nothing about an agent or a run it may
 * not reach (§5.3, §9.5).
 *
 * @module services/runs/sends/send-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import { ADDRESSES_NOT_YET, SEND_TO_AN_AGENT } from '../../../lib/sends/send-target.js';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';

/** The sentences, each a fixed string. */
export const SEND_SENTENCES = {
  unidentified: 'Make an API key for this program in Settings, then send it with each call.',
  noAgent: 'No agent you can send to has that name.',
  noRun: 'No run you can read has that id.',
  notYourRun: 'At its level, this key can stop only runs it started.',
  notAnAgent: SEND_TO_AN_AGENT,
  addressesNotYet: ADDRESSES_NOT_YET,
  twoConversations: 'The address names one conversation and `conversationKey` names another.',
  tooMany: 'Too many sends. Wait a moment, then try again.',
  tooManyRuns: 'Wait for one of your runs to finish.',
  tooManyReads: 'Too many reads. Wait a moment, then try again.',
  paused: 'This agent is paused. Resume it, then send again.',
  folderNeedsFull: 'A key needs Full autonomy to message an agent in that folder.',
  tooLarge: 'Those words are too long for this agent. Send fewer.',
  keyReused: 'That idempotency key was sent with a different request. Use a new key.',
  keyInFlight: 'The first request with that idempotency key is still being accepted.',
} as const;

/** One refusal: its problem code, its fixed sentence, and the other sentences it may say. */
export interface SendToolRefusal {
  /** The problem code. */
  readonly code: ProblemCode;
  /** The sentence sent for this refusal. */
  readonly detail: string;
  /** Other sentences this refusal may say, each sent as it is. */
  readonly alsoSays?: readonly string[];
  /** Send the refusal's own `retryAfterMs`, and so a `Retry-After` header. */
  readonly retries?: true;
}

/** The send's and the run reads' entries in the refusal table, keyed by tool code. */
export const SEND_TOOL_REFUSALS: Readonly<Record<string, SendToolRefusal>> = {
  // The registry's own refusal, before the gate (`approvalBindsCaller`).
  CALLER_UNIDENTIFIED: { code: 'caller_unidentified', detail: SEND_SENTENCES.unidentified },
  SEND_CALLER_UNIDENTIFIED: { code: 'caller_unidentified', detail: SEND_SENTENCES.unidentified },
  SEND_AGENT_NOT_FOUND: { code: 'not_found', detail: SEND_SENTENCES.noAgent },
  SEND_INVALID_TARGET: {
    code: 'invalid_request',
    detail: SEND_SENTENCES.notAnAgent,
    alsoSays: [SEND_SENTENCES.addressesNotYet, SEND_SENTENCES.twoConversations],
  },
  SEND_RATE_LIMITED: {
    code: 'rate_limited',
    detail: SEND_SENTENCES.tooMany,
    alsoSays: [SEND_SENTENCES.tooManyRuns, SEND_SENTENCES.tooManyReads],
    retries: true,
  },
  SEND_AGENT_PAUSED: { code: 'agent_paused', detail: SEND_SENTENCES.paused },
  SEND_FOLDER_NEEDS_FULL: { code: 'protected_folder', detail: SEND_SENTENCES.folderNeedsFull },
  SEND_TOO_LARGE: { code: 'request_too_large', detail: SEND_SENTENCES.tooLarge },
  SEND_KEY_REUSED: { code: 'idempotency_key_reused', detail: SEND_SENTENCES.keyReused },
  SEND_KEY_IN_FLIGHT: {
    code: 'idempotency_key_in_flight',
    detail: SEND_SENTENCES.keyInFlight,
    retries: true,
  },
  RUN_NOT_FOUND: { code: 'not_found', detail: SEND_SENTENCES.noRun },
  RUN_NOT_YOURS: { code: 'forbidden', detail: SEND_SENTENCES.notYourRun },
};

/** A tool code of {@link SEND_TOOL_REFUSALS}. */
export type SendRefusalCode = keyof typeof SEND_TOOL_REFUSALS & string;

/**
 * A send's or a run read's refusal, as the handler throws it.
 *
 * @param code - The tool code.
 * @param error - The sentence, when the entry lists more than one; else its own.
 * @param retryAfterMs - How long to wait, for the codes that retry.
 */
export function sendRefusal(
  code: SendRefusalCode,
  error?: string,
  retryAfterMs?: number
): CapabilityToolError {
  return new CapabilityToolError({
    code,
    error: error ?? SEND_TOOL_REFUSALS[code]!.detail,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });
}
