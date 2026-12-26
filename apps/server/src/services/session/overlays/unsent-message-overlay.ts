/**
 * Put back the messages an agent never got (DOR-5295).
 *
 * A turn stopped while it was starting, or whose start could not be saved, ends
 * before the runtime takes its words, so a runtime that keeps its own transcript
 * has no trace of them. DorkOS recorded the turn's opening words and its end;
 * this lays both back over the history, so nothing a person typed goes missing
 * when the chat is reloaded.
 *
 * Read from the session's live log too: a start that could not be saved is
 * usually a full disk, which refuses this record as well.
 *
 * @module services/session/overlays/unsent-message-overlay
 */
import { TURN_NOT_STARTED_CODE } from '@dorkos/shared/constants';
import { STOPPED_BEFORE_START } from '@dorkos/shared/schemas';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { ErrorPart, HistoryMessage } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import type { TurnRefusal } from '../launch/turn-not-started.js';
import { getSessionEventStore, peekProjector } from '../session-state-projector.js';
import { spliceByCreatedAt } from './splice-by-created-at.js';

/** Under the words of a turn a person stopped before it started. */
const STOPPED_LINE = 'Stopped. Your agent didn’t get this message.';

const START_NOT_RECORDED: TurnRefusal = 'start-not-recorded';

type TurnStart = Extract<SessionEvent, { type: 'turn_start' }>;
type TurnError = Extract<SessionEvent, { type: 'error' }>;

/** A turn that ended before its words went out. */
interface UnsentTurn {
  start: TurnStart;
  /** The error the chat showed; absent for a turn a person stopped. */
  error?: TurnError;
}

/** Add the turns among `events` whose words never went out, by the turn's `seq`. */
function collectUnsent(events: readonly SessionEvent[], into: Map<number, UnsentTurn>): void {
  let start: TurnStart | undefined;
  for (const event of events) {
    if (event.type === 'turn_start') start = event;
    else if (start === undefined) continue;
    else if (event.type === 'error') {
      if (event.code === TURN_NOT_STARTED_CODE && event.reason === START_NOT_RECORDED)
        into.set(start.seq, { start, error: event });
    } else if (event.type === 'turn_end' && event.terminalReason === STOPPED_BEFORE_START)
      into.set(start.seq, { start });
  }
}

/** What the chat shows for one of them: the words, then how it ended. */
function shown({ start, error }: UnsentTurn): HistoryMessage[] {
  const dated = start.at === undefined ? {} : { timestamp: new Date(start.at).toISOString() };
  const { seq: _seq, ...failure } = error ?? {};
  return [
    {
      id: `unsent-${start.seq}`,
      role: 'user',
      content: start.userMessage ?? '',
      // A room's post is its author's, never the person's own words (DOR-2113).
      ...(start.roomMessage ? { roomMessage: start.roomMessage } : {}),
      ...dated,
    },
    {
      id: `unsent-end-${start.seq}`,
      role: 'assistant',
      content: error ? '' : STOPPED_LINE,
      parts: [error ? (failure as ErrorPart) : { type: 'text', text: STOPPED_LINE }],
      ...dated,
    },
  ];
}

/**
 * Lay a session's unsent messages over its history. Never throws: a store that
 * cannot be read costs these rows and nothing else.
 *
 * @param sessionId - The canonical id the rows were recorded under.
 * @param messages - History as the runtime assembled it.
 */
export function overlayUnsentMessages(
  sessionId: string,
  messages: HistoryMessage[]
): HistoryMessage[] {
  const unsent = new Map<number, UnsentTurn>();
  collectUnsent(peekProjector(sessionId)?.replayFrom(0) ?? [], unsent);
  try {
    collectUnsent(getSessionEventStore()?.readUnsentTurns(sessionId) ?? [], unsent);
  } catch (err) {
    logger.warn('[unsent-messages] could not read recorded turns', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  const rows = [...unsent.values()]
    .filter(({ start }) => start.userMessage)
    .sort((a, b) => a.start.seq - b.start.seq)
    .flatMap(shown)
    // Undated (a turn from before turns were dated) sorts last, where it was typed.
    .map((message) => ({ message, createdAt: message.timestamp ?? '\uffff' }));
  return rows.length === 0 ? messages : spliceByCreatedAt(messages, rows, (row) => row.message);
}
