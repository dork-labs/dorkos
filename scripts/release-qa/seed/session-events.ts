/**
 * The seed's `session_events` rows (DOR-5740), the biggest table in a real home. Each payload is a
 * stored session event (`{ type, seq, ... }`, `services/session/replay/session-event-row.ts`):
 * random JSON there is a row the server skips with a warning, and at 1.4M rows the warnings alone
 * stop the boot. So events come in sessions, each a run of turns with consecutive seqs.
 *
 * @module scripts/release-qa/seed/session-events
 */
import { int, letters, pick, ulid, when, words } from './values.js';

/** Events in one invented session, on average. */
const PER_SESSION = 200;

/**
 * The column values for event `i` of `target`, in the table's column order.
 *
 * @param columns - The old build's `session_events` columns.
 * @param i - Which row this is, from 0. Each `i` maps to its own (session, seq), so rows never collide.
 * @param sessions - Session ids from {@link sessionIds}, made once by the caller.
 */
export function sessionEventRow(columns: string[], i: number, sessions: string[]): unknown[] {
  const session = sessions[i % sessions.length]!;
  const seq = Math.floor(i / sessions.length) + 1;
  const at = new Date(when()).toISOString();
  const lastOfTurn = seq % 25 === 0;
  const type =
    seq % 25 === 1
      ? 'status_change'
      : lastOfTurn
        ? 'turn_end'
        : pick([
            'text_delta',
            'text_delta',
            'text_delta',
            'tool_call',
            'tool_result',
            'thinking_delta',
          ]);
  const toolCallId = `qa-${letters(10)}`;
  const body: Record<string, unknown> =
    type === 'status_change'
      ? { status: 'running' }
      : type === 'text_delta' || type === 'thinking_delta'
        ? { text: `qa- ${words(1, 12)}` }
        : type === 'tool_call'
          ? { toolCallId, name: pick(['Read', 'Write', 'Bash', 'Grep']), input: {} }
          : type === 'tool_result'
            ? { toolCallId, output: `qa- ${words(1, 8)}`, isError: int(0, 20) === 0 }
            : {};
  const payload = JSON.stringify({ type, seq, sessionId: session, at, ...body });
  const values: Record<string, unknown> = { session_id: session, seq, payload, created_at: at };
  return columns.map((c) => values[c] ?? null);
}

/**
 * Session ids for `target` events.
 *
 * @param target - How many `session_events` rows the table gets.
 */
export function sessionIds(target: number): string[] {
  return Array.from({ length: Math.max(1, Math.round(target / PER_SESSION)) }, () => ulid());
}
