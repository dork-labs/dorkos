/**
 * The fixed sentences the claim feed's doors refuse with, and the refusal
 * table the capability mount answers them from (DOR-4978): the codes and
 * sentences their hand routes had, kept.
 *
 * Imports nothing but types, so the mount's refusal table can load it.
 *
 * @module services/relay/claim-feed/claim-feed-words
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** Every sentence the claim feed's doors refuse with, as the hand routes said it. */
export const CLAIM_FEED_SENTENCES = {
  notWaiting: 'That chat isn’t waiting to be claimed.',
  cannotLeave: 'This app can’t leave a chat yet.',
  leaveFailed: 'Couldn’t leave that chat. Try again.',
  agentUnknown: 'That agent isn’t registered. Pick another.',
  claimFailed: 'Couldn’t claim that chat. Try again.',
  /** An unexpected failure: the `/api` chain's own 500 sentence (`middleware/error-handler.ts`). */
  broke: 'DorkOS hit an error. It’s in the server log.',
} as const;

/** One refusal: its problem code, its fixed sentence and, when the hand route kept one, its status. */
interface ClaimFeedRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly status?: 501;
  /** Its other fixed sentences, as the mount's table takes them. */
  readonly alsoSays?: readonly string[];
  /** The refusal's own fields, kept out of the log (`loggableRefusal`). */
  readonly carries?: readonly string[];
}

const S = CLAIM_FEED_SENTENCES;

/** What a key's looser claim reads: the front-door bar's own two sentences. */
export const LOOSER_CLAIM_REFUSAL = {
  notTheOwner: 'Only the owner can change what a chat connection may do, in the app.',
  elsewhere: 'Change what a chat connection may do on the computer DorkOS runs on.',
} as const;

/** The claim feed's tool codes, each with the hand route's problem code and sentence. */
export const CLAIM_FEED_TOOL_REFUSALS: Readonly<Record<string, ClaimFeedRefusal>> = {
  UNCLAIMED_CHAT_NOT_WAITING: { code: 'not_found', detail: S.notWaiting },
  // No leave was wired at all: the hand route's 501.
  UNCLAIMED_CHAT_CANNOT_LEAVE: {
    code: 'temporarily_unavailable',
    detail: S.cannotLeave,
    status: 501,
  },
  UNCLAIMED_CHAT_LEAVE_FAILED: { code: 'internal_error', detail: S.leaveFailed },
  UNCLAIMED_CHAT_AGENT_UNKNOWN: { code: 'invalid_request', detail: S.agentUnknown },
  UNCLAIMED_CHAT_CLAIM_FAILED: { code: 'internal_error', detail: S.claimFailed },
  UNCLAIMED_CHAT_LOOSER: {
    code: 'operator_only',
    detail: LOOSER_CLAIM_REFUSAL.notTheOwner,
    alsoSays: [LOOSER_CLAIM_REFUSAL.elsewhere],
  },
  UNCLAIMED_CHAT_BROKE: { code: 'internal_error', detail: S.broke },
  // The claim names the route that holds the chat, as its hand route did: `claim-chat.ts`
  // rebuilds that sentence from `conflict`, and this one is only its fallback.
  UNCLAIMED_CHAT_TAKEN: {
    code: 'chat_already_bound',
    detail: 'Another agent already answers that chat.',
    carries: ['conflict'],
  },
};
