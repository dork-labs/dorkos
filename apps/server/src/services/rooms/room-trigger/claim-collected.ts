/**
 * Turning a waiting run's picked trigger into a claimed turn, or into the
 * notice that says why it could not be one. Each function takes the dispatcher
 * as `self`.
 *
 * @module server/services/rooms/room-trigger/claim-collected
 */
import { wakeForBudgetRefusal } from '../../heartbeats/room-wakes.js';
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import { newDispatchId } from '../../../lib/identity/dispatch-id.js';
import { type TriggerTarget } from '../room-claims.js';
import { type RoomCollection } from '../room-collect.js';
import type { RoomTriggerDispatcher } from '../room-trigger.js';

/**
 * Turn a waiting run's picked trigger into one claimed turn: afford it, and
 * claim it (T10b: the run's slot is already held, its chat already bound).
 *
 * Everything here is per TURN rather than per message, which is the half of
 * RP8 that shows up on a bill. **One budget reservation covers the whole
 * collected window** — three people talking at once cost one automatic turn,
 * not three. The read cursor no longer moves here: it moves to the picked
 * entry once the run records `started` (`waiting-runs.ts`, `markStarted`), so
 * a start that never ran moves nothing, and an entry after the pick stays
 * unread.
 *
 * The trigger is the NEWEST message the guard still allows, and the earlier
 * ones are context. Newest rather than oldest because the ambient window ends
 * at the triggering entry's `seq`, so triggering on the first of a burst would
 * put the rest above the ceiling and show the agent none of them. **Allowed
 * rather than simply last** — see {@link RoomTriggerDispatcher.chooseTrigger}.
 *
 * @param self - The dispatcher.
 * @param collection - What this agent has been asked and not yet answered.
 * @param chosen - The trigger the run picked, with the guard's verdict and its place.
 * @param sessionId - The run's chat: the member's seat.
 * @param chainId - The run's chain, which its answers are saved under.
 * @returns What to run, or `null` when the budget refused it (its line written).
 */
export function claimPicked(
  self: RoomTriggerDispatcher,
  collection: RoomCollection,
  chosen: NonNullable<ReturnType<RoomTriggerDispatcher['chooseTrigger']>>,
  sessionId: string | null,
  chainId?: string,
  continues?: TriggerTarget['continues']
): { room: Room; entry: RoomEntry; target: TriggerTarget } | null {
  const { room, authorId, agentPath, displayName } = collection;
  const entry = chosen.held.entry;
  const target: TriggerTarget = {
    authorId,
    agentPath,
    displayName,
    depth: chosen.decision.depth,
    engaged: chosen.held.engaged,
    ...(chosen.held.reason === 'conversation' || chosen.held.reason === 'lead'
      ? { answerOwed: chosen.held.reason }
      : {}),
    reason: chosen.held.reason,
    dispatchId: newDispatchId(),
    ...(continues ? { continues } : {}),
    sessionId: sessionId ?? '',
    lastReadSeq: self.deps.store.getMember(room.id, authorId)?.lastReadSeq ?? 0,
    arrivedDuringPrevTurn: new Set(
      collection.entries
        .slice(0, chosen.index)
        .filter((held) => held.arrivedDuringTurn)
        .map((held) => held.entry.id)
    ),
    gathered: new Set(collection.entries.slice(0, chosen.index).map((held) => held.entry.id)),
    answers: collection.entries.slice(0, chosen.index + 1).map((held) => ({
      id: held.entry.id,
      authorId: held.entry.authorId,
      sessionId: held.entry.sessionId,
      ...(held.entry.body.via ? { body: { via: held.entry.body.via } } : {}),
    })),
  };
  // A continuation is the turn its cut first attempt already counted (T10b-2, M2).
  const afford = continues
    ? { allowed: true as const, counted: false }
    : self.deps.budget.tryReserve(room.id);
  if (!afford.allowed) {
    self.notices.reportBudget(room, entry, afford.scope ?? 'room', target.dispatchId);
    wakeForBudgetRefusal(agentPath, chosen.held.reason, entry, self.deps.authors);
    return null;
  }
  if (afford.counted) self.notices.budgetRecovered(room.id);
  self.holdClaim({
    roomId: room.id,
    cascadeRoot: entry.cascadeRoot,
    authorId,
    agentPath,
    entryId: entry.id,
    dispatchId: target.dispatchId,
    depth: target.depth,
    aside: false,
    spokeViaTool: false,
    reactedViaTool: false,
    ...(chainId !== undefined ? { chainId } : {}),
    claimedAt: new Date().toISOString(),
    pastDeadline: false,
    activityPublishedAt: 0,
  });
  return { room, entry, target };
}

/**
 * Say, once per message per member, that a member's agent is gone.
 *
 * **Two ways to arrive here, one notice.** A member can be SELECTED as a
 * target and turn out to be a ghost (an `always` member, or one a live
 * room-mate's cascade reached), and a member can be NAMED by a person whose
 * `@ana` reached nobody because releasing that name is exactly what the ghost
 * mechanism does. The two overlap on the commonest shape of all — somebody
 * typing at an `always` ghost — so they are unioned before anything is
 * written rather than reported by two call sites that each look right alone.
 *
 * **Being named is a direct question, and direct questions are never damped.**
 * A ghost owns no name, so ordinary chatter cannot match one and there is no
 * spray path: a person gets back exactly as many lines as they wrote messages
 * naming it. A ghost reached by SELECTION alone is damped like a busy agent,
 * because that is a state and the most persistent one there is.
 *
 * @param room - The room the message landed in.
 * @param entry - The message.
 * @param gone - Every member whose agent is gone, from both routes.
 * @param namedUnreachable - The subset this message actually typed a name for.
 */
export function reportGone(
  self: RoomTriggerDispatcher,
  room: Room,
  entry: RoomEntry,
  gone: ReadonlySet<string>,
  namedUnreachable: readonly string[]
): void {
  if (gone.size === 0) return;
  const named = new Set(namedUnreachable);
  const records = self.deps.authors.getMany([...gone]);
  for (const authorId of gone) {
    const displayName = records.get(authorId)?.displayName ?? 'An agent';
    self.notices.reportSilence(
      room,
      entry,
      { authorId, displayName },
      'gone',
      // Nothing was ever claimed for this member, so it has no dispatch of its
      // own — and the ambient one belongs to whoever's reply triggered this.
      // Same rule as the cascade and busy refusals above.
      null,
      { namedDirectly: named.has(authorId) }
    );
  }
}
