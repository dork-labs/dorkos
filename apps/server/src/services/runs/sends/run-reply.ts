/**
 * A run's reply (spec `send-to-an-agent` §9.1): the last message the agent
 * wrote in the run's turn, read from the chat's history when the run is read.
 * A run record holds no words (`turns-survive-restarts` §4.1), so the history
 * is the only place the reply lives.
 *
 * **Which messages are the run's.** The message a run sends reaches the runtime
 * under an id made from its queue row, and a runtime that keeps that id keeps
 * it in its history. So the run's messages are the agent's messages after its
 * own sent one, up to the next message another run of the chat sent: exact, and
 * two quick runs can never lend each other words.
 *
 * A history without that id falls back to time: the agent's messages stamped
 * inside the turn. Runs of one chat never overlap, so between two of them the
 * line is the earlier one's end: a run's start is recorded a moment after its
 * turn begins, so its first words can be stamped before it. A history that keeps no times either falls back to the messages after
 * the last one it was sent, and only while no later run of the chat has
 * started: past that, which messages were this run's cannot be told, and the
 * reply says none.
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

/** What tells one run's place in its chat. */
type PlacedRun = Pick<TurnRun, 'id' | 'chatSeq' | 'startedAt' | 'endedAt' | 'queueMessageId'>;

/** What {@link runReplyOf} reads. */
export interface RunReplyFacts {
  /** The run, ended. */
  readonly run: PlacedRun & { readonly endedAt: string };
  /** Every run of its chat, in any order. */
  readonly chatRuns: readonly PlacedRun[];
  /** The chat's history, in order, as the app reads it. */
  readonly history: readonly HistoryMessage[];
  /** The id a queue row's message is sent to the runtime under. */
  readonly sentIdOf: (queueMessageId: string) => string;
}

/** An agent's message with words in it: tool-only steps and DorkOS's own rows are not replies. */
function said(message: HistoryMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.messageType === undefined &&
    message.content.trim() !== ''
  );
}

/** The first run of the chat to start after this one, when there is one. */
function nextRun({ run, chatRuns }: RunReplyFacts): PlacedRun | undefined {
  return chatRuns
    .filter((other) => other.chatSeq > run.chatSeq && other.startedAt !== null)
    .sort((a, b) => a.chatSeq - b.chatSeq)[0];
}

/**
 * The agent's messages after the one this run sent, up to the next one another
 * run sent, or `undefined` when the history does not keep the id it was sent
 * under. A next run whose message is not in the history (the runtime opened it by
 * itself) ends the stretch at this run's own end.
 */
function afterOwnMessage(facts: RunReplyFacts): HistoryMessage[] | undefined {
  const { run, chatRuns, history, sentIdOf } = facts;
  if (run.queueMessageId === null) return undefined;
  const own = sentIdOf(run.queueMessageId);
  const at = history.findIndex((message) => message.id === own);
  if (at < 0) return undefined;
  const others = new Set(
    chatRuns.flatMap((other) =>
      other.id !== run.id && other.queueMessageId !== null ? [sentIdOf(other.queueMessageId)] : []
    )
  );
  const rest = history.slice(at + 1);
  const end = rest.findIndex((message) => others.has(message.id));
  if (end >= 0) return rest.slice(0, end).filter(said);
  const last = nextRun(facts) ? Date.parse(run.endedAt) : Infinity;
  return rest.filter(
    (message) => said(message) && (!message.timestamp || Date.parse(message.timestamp) <= last)
  );
}

/** The agent's messages stamped inside the run's turn, and inside no neighbour's. */
function stampedInTurn(facts: RunReplyFacts): HistoryMessage[] {
  const { run, chatRuns, history } = facts;
  // A turn with no recorded start cannot say which messages were its own.
  if (!run.startedAt) return [];
  const before = chatRuns
    .filter((other) => other.chatSeq < run.chatSeq && other.endedAt !== null)
    .map((other) => Date.parse(other.endedAt!));
  // The grace holds only where no neighbour's words could be.
  const from = Math.max(Date.parse(run.startedAt) - TURN_GRACE_MS, ...before.map((at) => at + 1));
  const to = Date.parse(run.endedAt) + (nextRun(facts) ? 0 : TURN_GRACE_MS);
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
  const exact = afterOwnMessage(facts);
  if (exact) return exact;
  const timed = facts.history.some((message) => message.role === 'assistant' && message.timestamp);
  if (timed) return stampedInTurn(facts);
  return nextRun(facts) === undefined ? afterLastSent(facts.history) : [];
}

/**
 * The reply of an ended run, from its chat's history.
 *
 * @param facts - The run, its chat's runs and history, and the ids messages are sent under.
 * @returns The reply, without what its chat held (`replyFor` adds that); `text: null` when the run wrote nothing that can be told apart as its own.
 */
export function runReplyOf(facts: RunReplyFacts): Omit<RunReply, 'outsideWords'> {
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
