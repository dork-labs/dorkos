/**
 * Every ask whose TURN NEVER ENDED, across every session: the asks a process
 * death left with nothing to answer them (DOR-1439). The boot sweep
 * (`expire-orphaned-asks.ts`) closes each one.
 *
 * ## Why the bound is the turn, not the missing resolution
 *
 * "A prompt row with no resolution row" is the tempting definition and it is
 * wrong on the upgrade path. `'history'` sessions (codex, opencode) have
 * ALWAYS persisted their `approval_required` rows, because that mode flushes
 * a whole turn, but a resolution arriving AFTER its own `turn_end` was never
 * persisted at all, and a late resolution is a state the projector models on
 * purpose (`event-log-history.ts`, `applyLateReceipts`). So on the first boot
 * after DOR-1439 shipped, every legacy ask a person answered late looked
 * exactly like an ask nobody answered, and stamping it `expired` would rewrite
 * a real decision, durably and silently.
 *
 * A turn that ended is a turn whose ask was settled, whether or not the
 * settling was written down. A turn that never ended is the only thing a
 * parked ask can leave behind. So a `turn_end` at a higher `seq` clears
 * everything raised before it, and what survives is an ask whose turn is
 * genuinely gone. The same rule covers the rarer shape where the PROMPT
 * persisted and the RESOLUTION's write failed (`flushTurn` warns and swallows),
 * because that turn still reached its `turn_end`.
 *
 * ## Cost
 *
 * Only what follows a session's LAST `turn_end` can hold an open ask, so each
 * session is read backwards from its newest row and the read stops at the
 * first `turn_end` it meets. That is a few rows for almost every session, read
 * through the primary key. It used to be one forward scan of every row's
 * payload, which on a big install with a cold page cache held the boot for
 * 40 s (DOR-5687).
 *
 * A prompt whose resolution was trimmed away cannot appear as an orphan: the
 * trim keeps the NEWEST rows, and both the resolution and the `turn_end`
 * outrank the prompt they belong to, so the prompt goes first.
 *
 * @module services/session/orphaned-asks/unresolved-interactions
 */
import { and, desc, eq, lt, or, sessionEvents, sql, type Db } from '@dorkos/db';
import {
  isBlockingInteractionEvent,
  type BlockingInteractionEventType,
} from '@dorkos/shared/session-stream';
import type { PendingInteractionDTO } from '@dorkos/shared/types';
import { parsePayload } from '../replay/session-event-row.js';

/** One ask that was raised and never resolved, as the boot sweep receives it. */
export interface UnresolvedInteractionRow {
  /** The session the ask was raised in. */
  sessionId: string;
  /** The interaction id (the tool-use id, for a tool). */
  id: string;
  /** Which kind of prompt it was — a resolution cannot be read back without it. */
  kind: PendingInteractionDTO['type'];
  /** Server epoch ms the ask was raised at. */
  startedAt: number;
}

/** The prompt event types, mapped to the interaction kind each one raises. */
const ASK_KIND_BY_EVENT_TYPE: Readonly<
  Record<BlockingInteractionEventType, PendingInteractionDTO['type']>
> = {
  approval_required: 'approval',
  question_prompt: 'question',
  elicitation_prompt: 'elicitation',
};

/** Rows that can open, close or bound an ask; every other row is skipped unparsed. */
const ASK_ROWS = or(
  sql`${sessionEvents.payload} LIKE '%"type":"approval_required"%'`,
  sql`${sessionEvents.payload} LIKE '%"type":"question_prompt"%'`,
  sql`${sessionEvents.payload} LIKE '%"type":"elicitation_prompt"%'`,
  sql`${sessionEvents.payload} LIKE '%"type":"interaction_resolved"%'`,
  sql`${sessionEvents.payload} LIKE '%"type":"turn_end"%'`
);

/** Rows read per page while walking one session backwards. */
const TAIL_PAGE = 50;

/**
 * Every ask raised after its session's last `turn_end` and not resolved after
 * it, for every session.
 *
 * @param db - The DorkOS database.
 */
export function readUnresolvedInteractions(db: Db): UnresolvedInteractionRow[] {
  const sessions = db
    .selectDistinct({ sessionId: sessionEvents.sessionId })
    .from(sessionEvents)
    .all();
  return sessions.flatMap(({ sessionId }) => openAsksInTail(db, sessionId));
}

/**
 * Walk one session from its newest row back to its last `turn_end`. Seen
 * backwards, a resolution comes before the ask it settles, so it is noted
 * first and the ask is skipped when it turns up.
 *
 * @param db - The DorkOS database.
 * @param sessionId - The session to read.
 */
function openAsksInTail(db: Db, sessionId: string): UnresolvedInteractionRow[] {
  const resolved = new Set<string>();
  const open = new Map<string, UnresolvedInteractionRow>();
  let before = Number.MAX_SAFE_INTEGER;
  for (;;) {
    const page = db
      .select()
      .from(sessionEvents)
      .where(and(eq(sessionEvents.sessionId, sessionId), lt(sessionEvents.seq, before), ASK_ROWS))
      .orderBy(desc(sessionEvents.seq))
      .limit(TAIL_PAGE)
      .all();
    for (const row of page) {
      before = row.seq;
      const event = parsePayload(row);
      if (event === null) continue;
      if (event.type === 'turn_end') return [...open.values()].reverse();
      if (event.type === 'interaction_resolved') {
        resolved.add(event.id);
        continue;
      }
      if (!isBlockingInteractionEvent(event)) continue;
      if (resolved.has(event.id) || open.has(event.id)) continue;
      open.set(event.id, {
        sessionId,
        id: event.id,
        kind: ASK_KIND_BY_EVENT_TYPE[event.type],
        startedAt: event.startedAt,
      });
    }
    if (page.length < TAIL_PAGE) return [...open.values()].reverse();
  }
}
