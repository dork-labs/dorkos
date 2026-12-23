/**
 * Items for a beat (spec `one-wake-and-watchers` §10.4 gap 4, O13, P37): a
 * fire for a watch a beat's chat holds never starts a turn. It is kept, its
 * outcome `kept`, for the agent's next beat tick to read, and the kept fires
 * of one agent's beat chats are bounded, the oldest past the bound dropped
 * with one line in the audit trail that carries no message words.
 *
 * Functions over the machine store, which `wake-store.ts` calls, so the store
 * stays the one door to `wake_fires` (§4.3) without growing past its limit.
 * Each write runs inside the transaction its caller holds.
 *
 * @module services/runs/wakes/beat-items
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  wakeFires,
  wakeRegistrations,
  type Db,
} from '@dorkos/db';

/** The most kept fires one agent's beat chats may hold; older ones past it are dropped. */
const KEPT_FOR_BEAT_LIMIT = 20;

/** Whose beat a chat is, and every chat that agent's beats ran in. */
export interface BeatOfChat {
  /** The agent's Mesh id. */
  agentId: string;
  /** The chats the agent's beats ran in, by canonical key, the asked-about chat among them. */
  chatKeys: readonly string[];
}

/** A kept fire as the beat's next tick reads it. */
export interface KeptBeatItem {
  id: string;
  registrationId: string;
  /** The words as the agent reads them, already fenced. */
  content: string;
  fenceNonce: string;
  firedAt: string;
}

/** The one audit line for kept fires dropped past the bound. No message words. */
export interface BeatItemsDroppedLine {
  source: { surface: 'system' };
  action: 'wake.beat_items_dropped';
  operation: 'remove';
  outcome: 'ok';
  target: { type: 'agent'; id: string; name: string };
  summary: string;
}

/**
 * Keep one fire for the beat (outcome `kept`), then drop this agent's oldest
 * kept fires past {@link KEPT_FOR_BEAT_LIMIT} to `dropped`, with one audit
 * line when any went. A fire that already has a run or an outcome is left
 * alone. Inside the caller's transaction.
 *
 * @param db - The machine store.
 * @param fireId - The fire.
 * @param beat - The agent and its beat chats.
 * @param audit - Where the line for dropped items goes.
 * @returns Whether the fire was kept now, and how many older ones were dropped.
 */
export function keepFireForBeat(
  db: Db,
  fireId: string,
  beat: BeatOfChat,
  audit?: (line: BeatItemsDroppedLine) => void
): { kept: boolean; dropped: number } {
  const kept =
    db
      .update(wakeFires)
      .set({ outcome: 'kept' })
      .where(and(eq(wakeFires.id, fireId), isNull(wakeFires.runId), isNull(wakeFires.outcome)))
      .run().changes > 0;
  if (!kept) return { kept, dropped: 0 };
  const over = keptIdsNewestFirst(db, beat.chatKeys).slice(KEPT_FOR_BEAT_LIMIT);
  if (over.length === 0) return { kept, dropped: 0 };
  db.update(wakeFires)
    .set({ outcome: 'dropped' })
    .where(and(inArray(wakeFires.id, over), eq(wakeFires.outcome, 'kept')))
    .run();
  const items = over.length === 1 ? '1 older item' : `${over.length} older items`;
  const verb = over.length === 1 ? 'was' : 'were';
  audit?.({
    source: { surface: 'system' },
    action: 'wake.beat_items_dropped',
    operation: 'remove',
    outcome: 'ok',
    target: { type: 'agent', id: beat.agentId, name: beat.agentId },
    summary: `${items} for its next beat ${verb} dropped (more than ${KEPT_FOR_BEAT_LIMIT} waited).`,
  });
  return { kept, dropped: over.length };
}

/**
 * The kept fires of every registration these chats hold, oldest first: what
 * a beat's next tick reads.
 *
 * @param db - The machine store.
 * @param chatKeys - The agent's beat chats, by canonical key.
 * @param limit - At most this many.
 */
export function keptForBeat(db: Db, chatKeys: readonly string[], limit: number): KeptBeatItem[] {
  if (chatKeys.length === 0 || limit <= 0) return [];
  return db
    .select({
      id: wakeFires.id,
      registrationId: wakeFires.registrationId,
      content: wakeFires.content,
      fenceNonce: wakeFires.fenceNonce,
      firedAt: wakeFires.firedAt,
    })
    .from(wakeFires)
    .innerJoin(wakeRegistrations, eq(wakeFires.registrationId, wakeRegistrations.id))
    .where(and(inArray(wakeRegistrations.sessionId, [...chatKeys]), eq(wakeFires.outcome, 'kept')))
    .orderBy(asc(wakeFires.id))
    .limit(limit)
    .all();
}

/**
 * Mark a kept fire read by a beat's run: its run set and its outcome
 * cleared, only while it is still `kept`, so each is read once.
 *
 * @param db - The machine store.
 * @param fireId - The fire.
 * @param runId - The beat's run that read it.
 * @returns Whether it was still kept.
 */
export function readKeptFire(db: Db, fireId: string, runId: string): boolean {
  return (
    db
      .update(wakeFires)
      .set({ runId, outcome: null })
      .where(and(eq(wakeFires.id, fireId), eq(wakeFires.outcome, 'kept')))
      .run().changes > 0
  );
}

/** The ids of the kept fires these chats' registrations hold, newest first. */
function keptIdsNewestFirst(db: Db, chatKeys: readonly string[]): string[] {
  if (chatKeys.length === 0) return [];
  return db
    .select({ id: wakeFires.id })
    .from(wakeFires)
    .innerJoin(wakeRegistrations, eq(wakeFires.registrationId, wakeRegistrations.id))
    .where(and(inArray(wakeRegistrations.sessionId, [...chatKeys]), eq(wakeFires.outcome, 'kept')))
    .orderBy(desc(wakeFires.id))
    .all()
    .map((row) => row.id);
}
