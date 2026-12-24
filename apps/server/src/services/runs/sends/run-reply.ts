/**
 * A run's reply (spec `send-to-an-agent` §9.1): the last message the agent
 * wrote in the run's turn, read from the chat's history when the run is read.
 * A run record holds no words (`turns-survive-restarts` §4.1), so the history
 * is the only place the reply lives.
 *
 * The run's messages are the agent's messages stamped inside the turn's time,
 * so a turn queued behind it cannot lend it its words, and a turn that said
 * nothing never borrows an earlier one's. A history that keeps no times on the
 * agent's messages falls back to the messages after the last one it was sent,
 * and only while no later run of the chat has started: past that, which
 * messages were this run's cannot be told, and the reply says none.
 *
 * @module services/runs/sends/run-reply
 */
import { RUN_REPLY_MAX_CHARS, type RunReply } from '@dorkos/shared/agent-send-schemas';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { TurnRun } from '../run-types.js';

/**
 * How far either side of the turn's start and end a message's time may fall:
 * the runtime stamps its messages by its own clock, the run record by the
 * space side's, as the spin-off report back reads a turn (`report-text.ts`).
 */
const TURN_GRACE_MS = 1_000;

/** What {@link runReplyOf} reads. */
export interface RunReplyFacts {
  /** The run, ended: when its turn started, and when it ended. */
  readonly run: Pick<TurnRun, 'startedAt'> & { readonly endedAt: string };
  /** The chat's history, in order, as the app reads it. */
  readonly history: readonly HistoryMessage[];
  /** Whether a later run of the same chat has started. */
  readonly laterRunStarted: boolean;
}

/** An agent's message with words in it: tool-only steps and DorkOS's own rows are not replies. */
function said(message: HistoryMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.messageType === undefined &&
    message.content.trim() !== ''
  );
}

/** The agent's messages stamped inside the run's turn. */
function stampedInTurn(
  history: readonly HistoryMessage[],
  run: RunReplyFacts['run']
): HistoryMessage[] {
  // A turn with no recorded start cannot say which messages were its own.
  if (!run.startedAt) return [];
  const from = Date.parse(run.startedAt) - TURN_GRACE_MS;
  const to = Date.parse(run.endedAt) + TURN_GRACE_MS;
  return history.filter((message) => {
    if (!said(message) || !message.timestamp) return false;
    const at = Date.parse(message.timestamp);
    return at >= from && at <= to;
  });
}

/** The agent's messages after the last message it was sent. */
function afterLastSent(history: readonly HistoryMessage[]): HistoryMessage[] {
  let start = history.length;
  while (start > 0 && history[start - 1]!.role === 'assistant') start -= 1;
  return history.slice(start).filter(said);
}

/** The run's own messages, or none when they cannot be told apart (see the module doc). */
function runMessages(facts: RunReplyFacts): HistoryMessage[] {
  const timed = facts.history.some((message) => message.role === 'assistant' && message.timestamp);
  if (timed) return stampedInTurn(facts.history, facts.run);
  return facts.laterRunStarted ? [] : afterLastSent(facts.history);
}

/**
 * The reply of an ended run, from its chat's history.
 *
 * @param facts - The run, its chat's history, and whether a later run started.
 * @returns `text: null` when the run wrote nothing that can be told apart as its own.
 */
export function runReplyOf(facts: RunReplyFacts): RunReply {
  const messages = runMessages(facts);
  const last = messages.at(-1);
  const at = last?.timestamp ?? facts.run.endedAt;
  if (!last) return { text: null, at, moreInChat: false };
  const text = last.content.trim();
  const moreInChat = messages.length > 1;
  return text.length > RUN_REPLY_MAX_CHARS
    ? { text: text.slice(0, RUN_REPLY_MAX_CHARS), at, moreInChat, truncated: true }
    : { text, at, moreInChat };
}
