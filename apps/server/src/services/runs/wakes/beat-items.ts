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
import type { WakeEndCause } from './wake-types.js';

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
  /** The mini app that holds the fire's watch. */
  extensionId: string;
  /** The words as the agent reads them, already fenced. */
  content: string;
  fenceNonce: string;
  firedAt: string;
}

/** Whether a mini app is on; a throw means it could not be read. */
export type AppOn = (extensionId: string) => boolean;

/** The ends that drop a watch's kept fires with it: a person's Stop, or its app's (Security, O13). */
const ENDS_THAT_DROP_KEPT: ReadonlySet<WakeEndCause> = new Set(['person', 'app', 'app_removed']);

/** The one audit line for kept fires dropped past the bound. No message words. */
export interface BeatItemsDroppedLine {
  source: { surface: 'system' };
  action: 'wake.beat_items_dropped';
  operation: 'remove';
  outcome: 'ok';
  target: { type: 'agent'; id: string; name: string };
  summary: string;
}

/** The audit line for a beat's fire DorkOS could not confirm was the beat's own agent's. No message words. */
export interface BeatItemRefusedLine {
  source: { surface: 'system' };
  action: 'wake.beat_item_refused';
  operation: 'remove';
  outcome: 'ok';
  target: { type: 'wake_registration'; id: string; name: string };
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
 * a beat's next tick reads. With `appOn`, a fire whose mini app is off or
 * gone is dropped here, never shown (Security, O13); one whose app can't be
 * read is left kept and not shown. Inside the caller's transaction.
 *
 * @param db - The machine store.
 * @param chatKeys - The agent's beat chats, by canonical key.
 * @param limit - At most this many.
 * @param appOn - Whether a mini app is on, when the server wired the mini apps.
 */
export function keptForBeat(
  db: Db,
  chatKeys: readonly string[],
  limit: number,
  appOn?: AppOn
): KeptBeatItem[] {
  if (chatKeys.length === 0 || limit <= 0) return [];
  const kept = db
    .select({
      id: wakeFires.id,
      registrationId: wakeFires.registrationId,
      extensionId: wakeRegistrations.extensionId,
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
  return appOn ? shownWhileAppOn(db, kept, appOn) : kept;
}

/**
 * Which of these fires are still kept, checked as a beat's turn starts: one a
 * person's Stop or its app's end dropped while the beat waited is not, and
 * with `appOn` one whose mini app is off or gone is dropped here and one whose
 * app can't be read is left kept, as {@link keptForBeat} does. Either way its
 * words do not reach the turn. Inside the caller's transaction.
 *
 * @param db - The machine store.
 * @param fireIds - The fires the beat's prompt carried.
 * @param appOn - Whether a mini app is on, when the server wired the mini apps.
 */
export function stillKeptFires(db: Db, fireIds: readonly string[], appOn?: AppOn): Set<string> {
  if (fireIds.length === 0) return new Set();
  const kept = db
    .select({ id: wakeFires.id, extensionId: wakeRegistrations.extensionId })
    .from(wakeFires)
    .innerJoin(wakeRegistrations, eq(wakeFires.registrationId, wakeRegistrations.id))
    .where(and(inArray(wakeFires.id, [...fireIds]), eq(wakeFires.outcome, 'kept')))
    .all();
  return new Set((appOn ? shownWhileAppOn(db, kept, appOn) : kept).map((item) => item.id));
}

/**
 * The kept fires whose mini app is on. Those whose app is off or gone are
 * dropped; those whose app can't be read stay kept, unshown.
 */
function shownWhileAppOn<T extends { id: string; extensionId: string }>(
  db: Db,
  kept: T[],
  appOn: AppOn
): T[] {
  const off: string[] = [];
  const shown = kept.filter((item) => {
    const on = appIsOn(appOn, item.extensionId);
    if (on === false) off.push(item.id);
    return on === true;
  });
  if (off.length > 0) {
    db.update(wakeFires)
      .set({ outcome: 'dropped' })
      .where(and(inArray(wakeFires.id, off), eq(wakeFires.outcome, 'kept')))
      .run();
  }
  return shown;
}

/** Whether a mini app is on, or `undefined` when that can't be read. */
function appIsOn(appOn: AppOn, extensionId: string): boolean | undefined {
  try {
    return appOn(extensionId);
  } catch {
    return undefined;
  }
}

/**
 * A registration just ended: by a person's Stop, or by its mini app (`app`,
 * `app_removed`), drop the fires it had kept for a beat. Its ended notice,
 * written after, is not kept yet, so it still reaches the beat. Inside the
 * caller's transaction.
 *
 * @param db - The machine store.
 * @param registrationId - The registration.
 * @param by - What ended it.
 * @returns How many kept fires were dropped.
 */
export function dropKeptOfEndedWatch(db: Db, registrationId: string, by: WakeEndCause): number {
  if (!ENDS_THAT_DROP_KEPT.has(by)) return 0;
  return db
    .update(wakeFires)
    .set({ outcome: 'dropped' })
    .where(and(eq(wakeFires.registrationId, registrationId), eq(wakeFires.outcome, 'kept')))
    .run().changes;
}

/**
 * A fire for a beat's chat that DorkOS could not confirm, from the beat
 * records, was for a watch the beat's own agent asked for (Security, O13): no
 * asker, or another agent. (Records that could not be read end nothing: the
 * fire waits and looks again, `wake-delivery.ts`.) The fire is
 * dropped, its watch ended `chat_gone` as a room's chat's is, and one audit
 * line with no message words says so. Inside the caller's transaction.
 *
 * @param db - The machine store.
 * @param fireId - The fire.
 * @param registrationId - Its registration.
 * @param endedAt - When, as ISO 8601.
 * @param audit - Where the line goes.
 * @returns Whether the watch ended now.
 */
export function refuseFireForBeat(
  db: Db,
  fireId: string,
  registrationId: string,
  endedAt: string,
  audit?: (line: BeatItemRefusedLine) => void
): boolean {
  db.update(wakeFires)
    .set({ outcome: 'dropped' })
    .where(and(eq(wakeFires.id, fireId), isNull(wakeFires.runId), isNull(wakeFires.outcome)))
    .run();
  const ended =
    db
      .update(wakeRegistrations)
      .set({ state: 'ended', endedBy: 'chat_gone', endedAt })
      .where(and(eq(wakeRegistrations.id, registrationId), eq(wakeRegistrations.state, 'active')))
      .run().changes > 0;
  audit?.({
    source: { surface: 'system' },
    action: 'wake.beat_item_refused',
    operation: 'remove',
    outcome: 'ok',
    target: { type: 'wake_registration', id: registrationId, name: registrationId },
    summary: `An update for a beat’s chat was dropped${ended ? ' and its watch ended' : ''}: DorkOS could not confirm the beat’s agent asked for it.`,
  });
  return ended;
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
