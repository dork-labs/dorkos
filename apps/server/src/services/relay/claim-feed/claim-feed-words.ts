/**
 * The fixed sentences the claim feed's doors refuse with, and the refusal
 * table the capability mount answers them from (DOR-4978): the hand routes'
 * (`routes/unclaimed-chats.ts`) codes and sentences, kept.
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
} as const;

/** One refusal: its problem code, its fixed sentence and, when the hand route kept one, its status. */
interface ClaimFeedRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly status?: 501;
}

const S = CLAIM_FEED_SENTENCES;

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
};
