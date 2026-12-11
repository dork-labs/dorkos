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
 * Only what follows a session's LAST `turn_end` can hold an open ask, so one
 * query finds each session's last `turn_end` by reading back from its newest
 * row through the primary key, and returns only the rows after it: almost
 * always none. It used to be one forward scan of every row's payload, which on
 * a big install with a cold page cache held the boot for 40 s, and then one
 * paged query per session, which still read most of each history (DOR-5687).
 *
 * A prompt whose resolution was trimmed away cannot appear as an orphan: the
 * trim keeps the NEWEST rows, and both the resolution and the `turn_end`
 * outrank the prompt they belong to, so the prompt goes first.
 *
 * @module services/session/orphaned-asks/unresolved-interactions
 */
import { sql, type Db, type SessionEventRow } from '@dorkos/db';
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

/**
 * Every session's rows after its last `turn_end` (all of them for a session
 * that never ended a turn), in session then `seq` order.
 *
 * The inner lookup walks one session's primary key from its newest row and
 * stops at the first `turn_end`, which is usually the newest row itself. The
 * type is read with `json_extract`, not `LIKE`, so a `"type":"turn_end"`
 * nested inside another event's payload cannot pass for one; `json_valid`
 * guards it because `json_extract` throws on a malformed row, and a poisoned
 * row must cost one session's tail, not the whole read.
 */
const TAIL_ROWS = sql`
  WITH last_end AS MATERIALIZED (
    SELECT s.session_id AS session_id, (
      SELECT t.seq FROM session_events t
      WHERE t.session_id = s.session_id
        AND CASE WHEN json_valid(t.payload) THEN json_extract(t.payload, '$.type') END = 'turn_end'
      ORDER BY t.seq DESC
      LIMIT 1
    ) AS seq
    FROM (SELECT DISTINCT session_id FROM session_events) s
  )
  SELECT e.session_id AS sessionId, e.seq AS seq, e.payload AS payload, e.created_at AS createdAt
  FROM last_end
  JOIN session_events e
    ON e.session_id = last_end.session_id AND e.seq > coalesce(last_end.seq, -1)
  ORDER BY e.session_id, e.seq
`;

/**
 * Every ask raised after its session's last `turn_end` and not resolved after
 * it, for every session.
 *
 * @param db - The DorkOS database.
 */
export function readUnresolvedInteractions(db: Db): UnresolvedInteractionRow[] {
  const orphans: UnresolvedInteractionRow[] = [];
  // Rows arrive grouped by session, and an interaction id is a tool-call id,
  // unique only within its own session, so the open set restarts per session.
  let session: string | undefined;
  let open = new Map<string, UnresolvedInteractionRow>();
  for (const row of db.all<SessionEventRow>(TAIL_ROWS)) {
    if (row.sessionId !== session) {
      orphans.push(...open.values());
      open = new Map();
      session = row.sessionId;
    }
    const event = parsePayload(row);
    if (event === null) continue;
    if (event.type === 'turn_end') {
      open.clear();
      continue;
    }
    if (event.type === 'interaction_resolved') {
      open.delete(event.id);
      continue;
    }
    if (!isBlockingInteractionEvent(event)) continue;
    open.set(event.id, {
      sessionId: row.sessionId,
      id: event.id,
      kind: ASK_KIND_BY_EVENT_TYPE[event.type],
      startedAt: event.startedAt,
    });
  }
  orphans.push(...open.values());
  return orphans;
}
