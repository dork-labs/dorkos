/**
 * The run store's plain reads of the `turn_runs` table, kept out of
 * `run-store.ts`, which stays under the size rule. Each takes the database and
 * whatever the store would have read from its own options; none writes.
 *
 * @module services/runs/run-queries
 */
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
  turnRuns,
  LIVE_TURN_RUN_STATUSES,
  type Db,
} from '@dorkos/db';
import { toRun } from './run-rows.js';
import type { TurnRun } from './run-types.js';

/** Only one chat's rows, when a chat is given. */
const inChat = (chatKey: string | undefined) =>
  chatKey !== undefined ? [eq(turnRuns.sessionId, chatKey)] : [];

/**
 * Every chat's live run, oldest first.
 *
 * @param db - The database.
 */
export function selectLiveRuns(db: Db): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES]))
    .orderBy(turnRuns.createdAt)
    .all()
    .map(toRun);
}

/**
 * Rowless `queued` runs with no open start: handed over through the turn
 * port, the space side holds their words (§4.7), so with no open start they
 * are stranded. The store then drops the ones this process still holds.
 *
 * @param db - The database.
 * @param chatKey - Only this chat's, when given.
 */
export function selectRowlessWithoutStart(db: Db, chatKey?: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        eq(turnRuns.status, 'queued'),
        isNull(turnRuns.queueMessageId),
        sql`NOT EXISTS (SELECT 1 FROM "turn_effects" AS "start" WHERE "start"."run_id" =
          ${turnRuns.id} AND "start"."kind" = 'start_turn' AND "start"."state" IN ('pending', 'leased'))`,
        ...inChat(chatKey)
      )
    )
    .all()
    .map(toRun);
}

/**
 * Live runs another boot owned whose lease has run out (§7.1).
 *
 * @param db - The database.
 * @param epoch - This boot's epoch.
 * @param now - Now, epoch ms.
 * @param chatKey - Only this chat's, when given.
 */
export function selectForeignExpired(
  db: Db,
  epoch: string,
  now: number,
  chatKey?: string
): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES]),
        ne(turnRuns.ownerEpoch, epoch),
        lt(turnRuns.leaseUntil, now),
        ...inChat(chatKey)
      )
    )
    .all()
    .map(toRun);
}

/**
 * This boot's runs that are `started` or `running`.
 *
 * @param db - The database.
 * @param epoch - This boot's epoch.
 */
export function selectOwnTurnsRunning(db: Db, epoch: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        eq(turnRuns.ownerEpoch, epoch),
        inArray(turnRuns.status, ['started', 'running']),
        isNotNull(turnRuns.ownerEpoch)
      )
    )
    .all()
    .map(toRun);
}
