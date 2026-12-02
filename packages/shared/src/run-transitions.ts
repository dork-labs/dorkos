/**
 * The run record's legal status moves (spec `turns-survive-restarts` §4.3),
 * re-exported by `turn-port.ts`; kept apart so that file stays under the size
 * rule. Import it from `@dorkos/shared/turn-port`.
 *
 * @module shared/run-transitions
 */
import type { RunStatus } from './run-schemas.js';

/** One legal move of a run's status; `from: null` creates the run. */
export interface RunTransition {
  /**
   * The row of the spec's table (§4.3), for tracing a write back to its rule.
   * Rows 14 and 15 are the architect's additions to that table.
   */
  readonly row: number;
  /** The status before, or `null` when the write creates the run. */
  readonly from: RunStatus | null;
  /** The status after. */
  readonly to: RunStatus;
}

/**
 * The fifteen legal transitions (spec §4.3, plus rows 14 and 15); every other
 * pair is illegal. `starting` → `superseded` is one of the illegal ones.
 * The run store checks each write against this table and throws on a pair it
 * does not hold.
 */
export const RUN_TRANSITIONS: readonly RunTransition[] = [
  { row: 1, from: null, to: 'queued' },
  { row: 2, from: null, to: 'running' },
  { row: 3, from: 'queued', to: 'queued' },
  { row: 4, from: 'queued', to: 'starting' },
  { row: 5, from: 'queued', to: 'cancelled' },
  // Only from `queued`: a run whose words joined another run's turn. Never
  // from `starting` (see the `accepted` fact's `joinedRunId`).
  { row: 6, from: 'queued', to: 'superseded' },
  { row: 7, from: 'starting', to: 'started' },
  { row: 8, from: 'starting', to: 'queued' },
  { row: 9, from: 'starting', to: 'cancelled' },
  { row: 10, from: 'started', to: 'running' },
  { row: 11, from: 'started', to: 'ended' },
  { row: 12, from: 'running', to: 'ended' },
  { row: 13, from: 'ended', to: 'settled' },
  // A pause that cuts the turn before the agent did anything puts its row back
  // on the queue, held (DOR-4353, `holdStartedForPause` in
  // `apps/server/src/services/session/message-dispatcher/pause-hold.ts`).
  { row: 14, from: 'started', to: 'queued' },
  { row: 15, from: 'running', to: 'queued' },
];

/** The statuses no transition leaves (spec §4.3). */
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['settled', 'cancelled', 'superseded'];

/**
 * Whether a run may move from one status to another.
 *
 * @param from - The status before, or `null` for a run being created.
 * @param to - The status after.
 * @returns True only for a pair in {@link RUN_TRANSITIONS}.
 */
export function canTransition(from: RunStatus | null, to: RunStatus): boolean {
  return RUN_TRANSITIONS.some((transition) => transition.from === from && transition.to === to);
}
