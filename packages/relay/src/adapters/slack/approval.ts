/**
 * Slack tool approval handling.
 *
 * Renders Block Kit approval cards for `approval_required` StreamEvents,
 * manages pending approval timeouts, and provides the clearApprovalTimeout
 * helper used by the adapter facade when a button click resolves an approval.
 *
 * @module relay/adapters/slack/approval
 */
import type { WebClient } from '@slack/web-api';
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import type { AdapterOutboundCallbacks, DeliveryResult } from '../../types.js';
import {
  extractAgentIdFromEnvelope,
  extractSessionIdFromEnvelope,
} from '../../lib/payload-utils.js';
import type { ApprovalData } from '../../lib/payload-utils.js';
import { buildApprovalCard, shortToolName } from '../../lib/approval-card.js';
import type { ApprovalCard } from '../../lib/approval-card.js';
import { wrapSlackCall } from './stream.js';
import type { ThreadParticipationTracker } from './thread-tracker.js';

// === Approval timeout state ===

/** Entry tracking a pending approval timeout for a single tool call. */
interface PendingApprovalEntry {
  timer: ReturnType<typeof setTimeout>;
  channelId: string;
  messageTs: string;
  client: WebClient;
}

/** Instance-scoped container for Slack outbound state. */
export interface SlackOutboundState {
  pendingApprovalTimeouts: Map<string, PendingApprovalEntry>;
  /**
   * Stream keys this adapter has posted something for, and when.
   *
   * Read at `done` to tell an answer from a silence. A turn that ends having
   * posted nothing at all leaves the person looking at their own question with
   * no sign anything happened; one that posted a card, a partial answer, or an
   * **error** has already spoken and must not be contradicted.
   *
   * The timestamp exists so a turn whose terminal never arrives cannot hold a
   * key forever — see {@link markSpoken}.
   */
  spokenStreams: Map<string, number>;
  /**
   * Asks whose card offered only Deny, by {@link askKey}.
   *
   * An approve press for one of these is refused, whatever the press carries.
   * Kept across a timeout and a stop, because the ask can outlive both.
   */
  denyOnlyAsks: Set<string>;
}

/** Most deny-only asks remembered, oldest forgotten first. */
const MAX_DENY_ONLY_ASKS = 2_000;

/** One ask, by its chat and its tool call. */
function askKey(sessionId: string, toolCallId: string): string {
  return JSON.stringify([sessionId, toolCallId]);
}

/** Remember whether the card just built for an ask offers Approve. */
function recordCardButtons(state: SlackOutboundState, key: string, canApprove: boolean): void {
  state.denyOnlyAsks.delete(key);
  if (canApprove) return;
  state.denyOnlyAsks.add(key);
  if (state.denyOnlyAsks.size <= MAX_DENY_ONLY_ASKS) return;
  const oldest = state.denyOnlyAsks.values().next().value;
  if (oldest !== undefined) state.denyOnlyAsks.delete(oldest);
}

/**
 * Whether an ask's card offered only Deny.
 *
 * @param state - The outbound state container
 * @param sessionId - The session the ask belongs to
 * @param toolCallId - The tool call the ask is about
 */
export function isDenyOnlyAsk(
  state: SlackOutboundState,
  sessionId: string,
  toolCallId: string
): boolean {
  return state.denyOnlyAsks.has(askKey(sessionId, toolCallId));
}

/** Create a fresh outbound state container for a single adapter instance. */
export function createSlackOutboundState(): SlackOutboundState {
  return { pendingApprovalTimeouts: new Map(), spokenStreams: new Map(), denyOnlyAsks: new Set() };
}

/**
 * How long a "this turn has spoken" mark is kept when no terminal arrives (ms).
 *
 * A terminal is not guaranteed — the `done` publish upstream is best-effort —
 * and without a bound a long-lived adapter accumulates one key per turn
 * forever. Comfortably longer than any turn, because dropping a mark early
 * risks the one thing this must never do: telling somebody the agent said
 * nothing when it did.
 */
export const SPOKEN_TTL_MS = 60 * 60 * 1_000;

/** Most spoken-turn marks kept, for the pathological case the TTL is too slow for. */
const MAX_SPOKEN_ENTRIES = 2_000;

/**
 * Record that a turn has already put something on screen, and sweep the marks
 * that no terminal ever came for.
 *
 * @param spoken - The adapter's spoken-turn marks.
 * @param key - The stream key of the turn that spoke.
 */
export function markSpoken(spoken: Map<string, number>, key: string): void {
  const now = Date.now();
  for (const [k, at] of spoken) {
    if (now - at > SPOKEN_TTL_MS) spoken.delete(k);
  }
  spoken.delete(key); // refresh insertion order for the size cap below
  spoken.set(key, now);
  while (spoken.size > MAX_SPOKEN_ENTRIES) {
    const oldest = spoken.keys().next().value;
    if (oldest === undefined) break;
    spoken.delete(oldest);
  }
}

/**
 * Clear all pending approval timeouts and dispose of timers.
 *
 * Called during adapter shutdown to prevent leaked timers.
 *
 * @param state - The outbound state container to clear
 */
export function clearAllApprovalTimeouts(state: SlackOutboundState): void {
  for (const entry of state.pendingApprovalTimeouts.values()) {
    clearTimeout(entry.timer);
  }
  state.pendingApprovalTimeouts.clear();
  state.spokenStreams.clear();
}

/**
 * Clear an approval timeout after a button click.
 *
 * @param state - The outbound state container
 * @param toolCallId - The tool call ID whose timeout should be cleared
 */
export function clearApprovalTimeout(state: SlackOutboundState, toolCallId: string): void {
  const entry = state.pendingApprovalTimeouts.get(toolCallId);
  if (entry) {
    clearTimeout(entry.timer);
    state.pendingApprovalTimeouts.delete(toolCallId);
  }
}

// === Approval card ===

/** Most characters Slack takes in one section's text object. */
const SLACK_TEXT_OBJECT_LIMIT = 3_000;

/** Most characters of text on one card, Slack's own advice for one message. */
const SLACK_CARD_LIMIT = 4_000;

/** Escape the three characters Slack reads as control characters in any text object. */
function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The escaped text of each section of a card, in order. */
function sectionTexts(card: ApprovalCard): string[] {
  const body = card.canApprove ? [card.request, ...card.notes] : [card.line];
  return [`Tool approval required: ${card.toolName}`, ...body].map(escapeSlack);
}

/** Whether every section, and the card as a whole, is within Slack's limits. */
function fitsSlack(card: ApprovalCard): boolean {
  const lengths = sectionTexts(card).map((text) => text.length);
  return (
    lengths.every((length) => length <= SLACK_TEXT_OBJECT_LIMIT) &&
    lengths.reduce((total, length) => total + length, 0) <= SLACK_CARD_LIMIT
  );
}

/**
 * A section whose text shows as typed: no mrkdwn, no links, no emoji codes, and
 * open from the start rather than folded behind "See more".
 */
function plainSection(text: string) {
  return {
    type: 'section' as const,
    text: { type: 'plain_text' as const, text, emoji: false },
    expand: true,
  };
}

// === Approval handler ===

/**
 * Render a Block Kit approval card and post it to Slack.
 *
 * A card that shows the whole request has Approve and Deny buttons. Any other
 * card has only Deny. The button value field encodes only the IDs needed for
 * the round-trip — not the full tool input — to keep payloads small and avoid
 * sensitive data leakage.
 *
 * @param channelId - Slack channel ID to post to
 * @param threadTs - Optional thread timestamp for threading
 * @param data - Parsed approval data (toolCallId, toolName, input, timeoutMs)
 * @param envelope - The original relay envelope
 * @param client - Slack WebClient
 * @param callbacks - Outbound tracking callbacks
 * @param startTime - Delivery start timestamp for duration tracking
 */
export async function handleApprovalRequired(
  channelId: string,
  threadTs: string | undefined,
  data: ApprovalData,
  envelope: RelayEnvelope,
  client: WebClient,
  callbacks: AdapterOutboundCallbacks,
  startTime: number,
  state: SlackOutboundState,
  threadTracker?: ThreadParticipationTracker
): Promise<DeliveryResult> {
  const agentId = extractAgentIdFromEnvelope(envelope) ?? 'unknown';
  const sessionId = extractSessionIdFromEnvelope(envelope) ?? 'unknown';
  const card = buildApprovalCard(data, fitsSlack);
  const [heading = '', ...body] = sectionTexts(card);
  recordCardButtons(state, askKey(sessionId, data.toolCallId), card.canApprove);

  const buttonValue = JSON.stringify({
    toolCallId: data.toolCallId,
    sessionId,
    agentId,
  });

  let postedTs: string | undefined;
  const result = await wrapSlackCall(
    async () => {
      const res = await client.chat.postMessage({
        channel: channelId,
        ...(threadTs ? { thread_ts: threadTs } : {}),
        // Notifications and screen readers read this line in place of the blocks.
        text: heading,
        mrkdwn: false,
        blocks: [
          ...[heading, ...body].map(plainSection),
          {
            type: 'actions',
            block_id: 'tool_approval',
            elements: [
              ...(card.canApprove
                ? [
                    {
                      type: 'button' as const,
                      text: { type: 'plain_text' as const, text: 'Approve' },
                      style: 'primary' as const,
                      action_id: 'tool_approve',
                      value: buttonValue,
                    },
                  ]
                : []),
              {
                type: 'button',
                text: { type: 'plain_text', text: 'Deny' },
                style: 'danger',
                action_id: 'tool_deny',
                value: buttonValue,
              },
            ],
          },
        ],
      });
      postedTs = res.ts;
    },
    callbacks,
    startTime,
    true
  );

  // Mark thread participation after successful approval card post
  if (result.success && threadTracker && threadTs) {
    threadTracker.markParticipating(channelId, threadTs);
  }

  // Register timeout to update message when approval expires
  if (result.success && postedTs && data.timeoutMs > 0) {
    const msgTs = postedTs;
    const timer = setTimeout(async () => {
      state.pendingApprovalTimeouts.delete(data.toolCallId);
      try {
        await client.chat.update({
          channel: channelId,
          ts: msgTs,
          text: ':hourglass: Tool approval timed out',
          blocks: [
            {
              type: 'section',
              text: { type: 'mrkdwn', text: ':hourglass: *Tool Approval Timed Out*' },
            },
            plainSection(escapeSlack(shortToolName(data.toolName))),
          ],
        });
      } catch {
        /* best-effort — message may have been deleted */
      }
    }, data.timeoutMs);
    state.pendingApprovalTimeouts.set(data.toolCallId, {
      timer,
      channelId,
      messageTs: msgTs,
      client,
    });
  }

  return result;
}
