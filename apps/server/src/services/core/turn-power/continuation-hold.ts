import {
  withinSessionBirthWrite,
  withSessionBirthWrite,
  SessionBirthWriteError,
} from '../runtime-seam/session-birth-write.js';
/**
 * Whether a chat's latest turn read words DorkOS cannot vouch for, kept on the
 * chat's row so it outlives a restart (DOR-3037).
 *
 * A turn a network sign-in started (or a stranger's) runs at the runtime's
 * default at most. Every turn that later picks the same chat up on its own,
 * with nobody newly asking — an approval's answer delivered, an automatic
 * resume or handoff after a usage limit, a nudge after a sign-in, a wake after
 * a restart cut background work short — would otherwise run at the agent's own
 * level on that turn's words. `ceilingForCarryOn` is the one answer those paths ask,
 * from this hold and the limit the held turn started with ({@link turnHoldOf}).
 *
 * Written by the turn-level seam on every turn a person, an agent or a stranger
 * starts (`recordTurnLevels`), and only when the answer changes, so the hot path
 * adds no write for an ordinary turn. A turn this hold itself clamped
 * (`MessageOpts.continuationHold`) writes nothing: it read no new words, so it
 * leaves the answer the last real turn gave.
 *
 * A chat with no record reads as NOT held (DOR-3203). Only a turn that really
 * read words DorkOS cannot vouch for writes `true`, and every chat that ran
 * before the column existed is settled to `false` by its migration; reading
 * "nothing recorded" as held clamped every such chat woken after the 0.124.1
 * upgrade, and each clamped turn then recorded itself as held. A record that
 * exists but cannot be READ is the other case: it may say held, so it is.
 *
 * @module services/core/turn-power/continuation-hold
 */
import {
  eq,
  inArray,
  sessionBirthAllocations,
  sessionMetadata,
  sql,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { primaryOf, queueKeyOf } from '../../session/resolution/session-key-registry.js';
import { logger } from '../../../lib/logger.js';
import { env } from '../../../env.js';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import {
  WRITTEN_MAX,
  joinCeilings,
  keyLimitOf,
  limitIsByKey,
  mergedHolds,
  mergedSender,
  mergedTeammates,
  remember,
  senderCounts,
  storedLimitOf,
  type MovedChatRecord,
} from '@dorkos/shared/merged-holds';

// A chat's first id, beside {@link chatKeys}, for the records that keep one entry per chat.
export { primaryOf };

let db: Db | undefined;

/** Whether a chat's latest turn was held, and the limit it started with when it was. */
interface TurnHold {
  readonly held: boolean;
  readonly limit: string | null;
  /** Another process left the chat held, and no turn since was free: this one may not know why. */
  readonly earlier: boolean;
}

/** What this process last wrote per chat, so an unchanged answer writes nothing. */
const written = new Map<string, TurnHold>();

/** The limit each chat's latest turn started with, for a hold a read sets midway. */
const limits = new Map<string, string>();

/** What could not be saved of a chat's latest turn: until it is, the row is an earlier turn's. */
const unsaved = new Map<string, TurnHold>();

/** How long after a failed save each retry waits, in milliseconds. */
const HOLD_RETRY_MS = [250, 1_000, 5_000, 30_000, 120_000];

/** Chats this process recorded as holding a stranger's words; the record never clears. */
const strangers = new Set<string>();

/**
 * Hand over (or clear) the database the hold is kept in.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setContinuationHoldDb(handle: Db | undefined): void {
  db = handle;
  written.clear();
  limits.clear();
  unsaved.clear();
  strangers.clear();
}

/** One turn as the bridged-sender record reads it (DOR-4593). */
export interface BridgedTurn {
  /** Whether the turn carried the outsider mark. */
  readonly marked: boolean;
  /** Whether a Telegram or Slack message started it (`MessageOpts.turnStarter`). */
  readonly bridged: boolean;
}

/**
 * Record whose words a chat holds, for a bridged Telegram or Slack chat (DOR-4593). Any marked
 * turn, or a bridged turn while stranger marking is off (nothing then tells the owner from a
 * stranger), records `stranger`, which nothing clears. Only an unmarked bridged turn with marking
 * on, from a sender the binding vouched for, records `vouched`, and only on a chat with no record.
 * A turn the owner types in the app, or one a continuation's hold clamped, proves nothing and
 * writes nothing. Never throws: a failed write leaves the chat not known, which reads as a
 * stranger's.
 *
 * Only a bridged chat has a bridge to record (DOR-4698): a bridged turn, or a chat whose stored
 * launch origin is a binding's. A marked turn anywhere else still records its hold
 * ({@link noteTurnHold}) and what it read, but not this; stamping it on every marked chat let the
 * outsider hold that ran through agent chats outlive the fix that stopped it.
 *
 * @param sessionId - The id the turn was sent under.
 * @param turn - Whether the turn was marked, and whether a bridged message started it.
 * @param markStrangerTurns - DOR-3858's boot flag; this boot's value by default.
 */
export function noteBridgedSender(
  sessionId: string,
  turn: BridgedTurn,
  markStrangerTurns = env.DORKOS_MARK_STRANGER_TURNS
): void {
  const stranger = turn.marked || (turn.bridged && !markStrangerTurns);
  if (!stranger && !turn.bridged) return;
  if (!db) return;
  if (!turn.bridged && !chatLaunchedByBinding(sessionId)) return;
  // Under every id the chat answers to: a rename moves the row to the newest id while this
  // process files the chat under its first, and a turn may be sent under either.
  for (const key of chatKeys(sessionId)) {
    if (strangers.has(key)) continue;
    // Known here before the write, so a failed write still reads as a stranger's in this process.
    if (stranger) {
      strangers.add(key);
      if (strangers.size > WRITTEN_MAX) strangers.delete(strangers.values().next().value as string);
    }
    try {
      withSessionBirthWrite(db, key, undefined, (tx) =>
        tx
          .insert(sessionMetadata)
          .values({
            sessionId: key,
            runtime: null,
            createdAt: new Date().toISOString(),
            bridgedSender: stranger ? 'stranger' : 'vouched',
          })
          .onConflictDoUpdate({
            target: sessionMetadata.sessionId,
            // `stranger` overwrites `vouched`, never `carried` or a value this version does not
            // know; `vouched` only fills a chat with no record.
            set: {
              bridgedSender: stranger
                ? sql`case when coalesce(${sessionMetadata.bridgedSender}, 'vouched') = 'vouched' then 'stranger' else ${sessionMetadata.bridgedSender} end`
                : sql`coalesce(${sessionMetadata.bridgedSender}, 'vouched')`,
            },
          })
          .run()
      );
    } catch (err) {
      logger.warn('[continuation-hold] could not record whose words a bridged chat holds', {
        sessionId: key,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * The ids a chat's record is kept under, once each: the one in hand, the chat's first, and the
 * newest, which its durable rows were moved to (`queueKeyOf`).
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatKeys(sessionId: string): string[] {
  return [...new Set([sessionId, primaryOf(sessionId), queueKeyOf(sessionId)])];
}

/** The launch origin a chat started by a Telegram or Slack binding is stored with. */
const BINDING_LAUNCH_ORIGIN = 'relay-binding';

/**
 * Whether a chat's stored launch origin is a binding's, under any id it answers to (DOR-4698): the
 * server's own record, which no agent sets. `true` when the record cannot be read, the stricter
 * answer for both readers; `false` with no database or no row.
 *
 * @param sessionId - The chat.
 */
export function chatLaunchedByBinding(sessionId: string): boolean {
  const handle = db;
  if (!handle) return false;
  try {
    return chatKeys(sessionId).some(
      (key) =>
        handle
          .select({ origin: sessionMetadata.launchOrigin })
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, key))
          .get()?.origin === BINDING_LAUNCH_ORIGIN
    );
  } catch (err) {
    logger.warn('[continuation-hold] could not read how a chat was started', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/**
 * Whether the store holds any record of a chat, under any id it answers to (DOR-4698). A chat with
 * none is unknown, and a sender nobody knows is not clean. `false` with no database, and when the
 * record cannot be read.
 *
 * @param sessionId - The chat.
 */
export function chatRecordKnown(sessionId: string): boolean {
  return chatCreatedAt(sessionId) !== undefined;
}

/**
 * When the store first recorded a chat, under the first id it answers to that has a record, as ISO
 * 8601 (fewer-asks §6: a chat older than its first recorded turn ran turns nobody recorded).
 * `undefined` with no database, no record, or a record that cannot be read.
 *
 * @param sessionId - The chat.
 */
export function chatCreatedAt(sessionId: string): string | undefined {
  const handle = db;
  if (!handle) return undefined;
  try {
    for (const key of chatKeys(sessionId)) {
      const row = handle
        .select({ createdAt: sessionMetadata.createdAt })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, key))
        .get();
      if (row) return row.createdAt;
    }
    return undefined;
  } catch (err) {
    logger.warn('[continuation-hold] could not read whether a chat is known', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * Whether a bridged chat holds only words from a sender its binding vouched for (DOR-4593): only
 * when its row under every id it answers to here says so.
 * `false` when it ever held a stranger's, when nothing is recorded, when there is no database, and
 * when the record cannot be read: each reads as a stranger's.
 *
 * @param sessionId - The chat.
 */
export function bridgedSenderVouched(sessionId: string): boolean {
  const keys = chatKeys(sessionId);
  const handle = db;
  if (!handle || keys.some((key) => strangers.has(key))) return false;
  try {
    return keys.every(
      (key) =>
        handle
          .select({ sender: sessionMetadata.bridgedSender })
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, key))
          .get()?.sender === 'vouched'
    );
  } catch (err) {
    logger.warn('[continuation-hold] could not read whose words a bridged chat holds', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Whether a stranger's words ever reached a chat (DOR-3969): its record says a stranger's, which a
 * turn that started marked writes and nothing clears, or words carried from the chat it continues.
 * `true` when the record cannot be read; `false` with no database.
 *
 * @param sessionId - The chat.
 */
export function chatHeldStrangerWords(sessionId: string): boolean {
  const keys = chatKeys(sessionId);
  const handle = db;
  if (keys.some((key) => strangers.has(key))) return true;
  if (!handle) return false;
  try {
    return chatRows(handle, sessionId).some((row) => senderCounts(row.sender) !== 'never');
  } catch (err) {
    logger.warn('[continuation-hold] could not read whose words a chat holds', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/**
 * Whether a chat continues one that held outside words from its connection: its record says
 * `carried`, whatever started this chat. `'unreadable'` when the record cannot be read; `false`
 * with no database.
 *
 * @param sessionId - The chat.
 */
export function chatContinuesOutsideWords(sessionId: string): boolean | 'unreadable' {
  if (!db) return false;
  try {
    return chatRows(db, sessionId).some((row) => senderCounts(row.sender) === 'always');
  } catch (err) {
    logger.warn('[continuation-hold] could not read whether a chat continues another', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return 'unreadable';
  }
}

/** What each of a chat's rows keeps for the chat that continues it. Throws when unreadable. */
function chatRows(handle: Db, sessionId: string) {
  return handle
    .select({
      limit: sessionMetadata.lastTurnLimit,
      teammates: sessionMetadata.lastTurnTeammates,
      sender: sessionMetadata.bridgedSender,
      origin: sessionMetadata.launchOrigin,
    })
    .from(sessionMetadata)
    .where(inArray(sessionMetadata.sessionId, chatKeys(sessionId)))
    .all();
}

/**
 * What a chat that continues another, with its summary in front of it, keeps of the old chat's
 * records:
 *
 * - `carried`, when a binding started the old chat and not every row it has says its sender was
 *   vouched for, or when the old chat was itself carried. No turn clears it.
 * - The hold, when the old chat's latest turn was held or its words are carried, with no limit of
 *   its own: the new chat reads the old one's words.
 * - The limit of the key behind its latest turn, and that turn's teammates.
 *
 * Read in the transaction that makes the move, on the same connection, so nothing lands between.
 *
 * @param fromId - The chat being continued, by any id it answers to.
 * @param opts.startsHeld - The new chat starts held whatever the old chat's records say.
 * @throws When the old chat's records cannot be read: a move that cannot read them is not made.
 */
export function movedChatRecord(
  fromId: string,
  opts: { startsHeld?: boolean } = {}
): MovedChatRecord {
  if (!db) return {};
  const rows = chatRows(db, fromId);
  const strangerHere = chatKeys(fromId).some((key) => strangers.has(key));
  const vouched = !strangerHere && rows.every((row) => row.sender === 'vouched');
  const linked = rows.some((row) => row.origin === BINDING_LAUNCH_ORIGIN);
  const carried = (linked && !vouched) || rows.some((row) => senderCounts(row.sender) === 'always');
  const hold = turnHoldOf(fromId);
  const held = opts.startsHeld === true || hold.held || carried;
  const limit = [...rows.map((row) => row.limit), hold.limit].reduce<string | null>(
    (kept, next) =>
      mergedHolds(
        { lastTurnHeld: held, lastTurnLimit: kept, bridgedSender: null },
        { lastTurnHeld: null, lastTurnLimit: next, bridgedSender: null }
      ).lastTurnLimit,
    null
  );
  const teammates = rows.reduce<string | null>(
    (kept, row) => mergedTeammates(kept, row.teammates),
    null
  );
  return {
    ...(held ? { lastTurnHeld: true } : {}),
    ...(limit !== null ? { lastTurnLimit: limit } : {}),
    ...(teammates !== null ? { lastTurnTeammates: teammates } : {}),
    ...(carried ? { bridgedSender: 'carried' as const } : {}),
  };
}

/**
 * Carry a chat's bridged-sender record from the id it was filed under to the id it is now known
 * by, when this process learns the link (DOR-4593). A bridged turn after a restart is sent under
 * the chat's born id before the link is learned, so its record lands on that id alone; without
 * this, a later restart reads the newer id's older record. The newer id keeps the stricter of the
 * two: carried or a stranger's if either was, not known if either is, vouched only if both were. A born id
 * with no record carries nothing. Never throws.
 *
 * @param fromId - The id the chat was filed under.
 * @param toId - The id it is now known by.
 */
export function carryBridgedSender(fromId: string, toId: string): void {
  if (!db || fromId === toId) return;
  try {
    const merged = withSessionBirthWrite(db, toId, undefined, (tx) => {
      // This best-effort alias notification is not the authenticated rekey owner.
      if (
        tx
          .select()
          .from(sessionBirthAllocations)
          .where(eq(sessionBirthAllocations.sessionId, fromId))
          .get()
      )
        throw new SessionBirthWriteError('context');
      const senderOf = (id: string) =>
        tx
          .select({ sender: sessionMetadata.bridgedSender })
          .from(sessionMetadata)
          .where(eq(sessionMetadata.sessionId, id))
          .get();
      const from = senderOf(fromId);
      if (!from) return;
      const to = senderOf(toId);
      const merged = to ? mergedSender(from.sender, to.sender) : from.sender;
      if (to && to.sender === merged) return;
      tx.insert(sessionMetadata)
        .values({
          sessionId: toId,
          runtime: null,
          createdAt: new Date().toISOString(),
          bridgedSender: merged,
        })
        .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: { bridgedSender: merged } })
        .run();
      return merged;
    });
    if (senderCounts(merged) !== 'never') strangers.add(toId);
  } catch (err) {
    logger.warn('[continuation-hold] could not carry whose words a bridged chat holds', {
      fromId,
      toId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Keep the limit a chat's turn started with, for {@link noteTurnHold} at its start or midway.
 *
 * @param sessionId - The id the turn was sent under.
 * @param limit - The limit (`storedLimitOf`).
 */
export function noteTurnLimit(sessionId: string, limit: string): void {
  remember(limits, primaryOf(sessionId), limit);
}

/**
 * Record whether a chat's latest turn was held, with the limit it started with, in one write. A
 * turn that wasn't held keeps its limit only when a key started it (`TurnPermissionLevel.byKey`).
 * One that is, with no limit noted here, keeps the row's key limit beside the hold.
 * Never throws. After a failed write this process reads the chat as held when either this turn or
 * the last answer was, with a limit that is not known. It is saved again shortly ({@link
 * retryHold}), and by the next call.
 *
 * @param sessionId - The id the turn was sent under.
 * @param held - Whether a hold bound the turn.
 */
export function noteTurnHold(sessionId: string, held: boolean): void {
  const key = primaryOf(sessionId);
  const earlier = held && earlierHold(sessionId);
  const limit = limits.get(key) ?? (held ? heldLimitOf(sessionId) : null);
  const now: TurnHold = { held, limit: held || limitIsByKey(limit) ? limit : null, earlier };
  const last = written.get(key);
  const saved = last?.held === now.held && last.limit === now.limit && !unsaved.has(key);
  if (!db || saved) return;
  const set = { lastTurnHeld: now.held, lastTurnLimit: now.limit };
  if (!writeChatRow(sessionId, set, 'the turn hold')) {
    remember(unsaved, key, now);
    retryHold(sessionId, key, now);
    return;
  }
  unsaved.delete(key);
  remember(written, key, now);
}

/**
 * Save a hold again that could not be saved, so a restart does not trust the earlier turn's row.
 * Only rows that exist are changed: a chat with none has nothing to trust, and its birth is not
 * this write's to make. Stops once saved, once a newer turn takes over, or after the last retry.
 */
function retryHold(sessionId: string, key: string, hold: TurnHold, tries = 0): void {
  const wait = HOLD_RETRY_MS[tries];
  const handle = db;
  if (wait === undefined || !handle) return;
  const timer = setTimeout(() => {
    if (db !== handle || unsaved.get(key) !== hold) return;
    const keys = chatKeys(sessionId);
    try {
      const { changes } = handle
        .update(sessionMetadata)
        .set({ lastTurnHeld: hold.held, lastTurnLimit: hold.limit })
        .where(inArray(sessionMetadata.sessionId, keys))
        .run();
      if (changes < new Set(keys).size) return;
      unsaved.delete(key);
      remember(written, key, hold);
    } catch {
      retryHold(sessionId, key, hold, tries + 1);
    }
  }, wait);
  timer.unref();
}

/**
 * Trust no limit read here until a later turn's answer is saved; `held` reads the chat as another
 * process's hold as well. Only this memory: `raiseChatRow` writes the row.
 * @param sessionId - The chat.
 * @param held - Whether the chat is held.
 */
export function holdWithNoLimit(sessionId: string, held: boolean): void {
  const key = primaryOf(sessionId);
  written.delete(key);
  limits.delete(key);
  remember(unsaved, key, { held, limit: null, earlier: held });
}

/**
 * Write what a turn leaves on its chat's row, under every id the chat answers to (DOR-4515): after
 * a rename its row moves to the newer id, and after a restart nothing links the two, so a column
 * kept only under the first id is lost. An outstanding allocation under any id refuses the whole
 * write. Never throws.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param set - The columns to write.
 * @param what - What the columns hold, for the log line a failed write leaves.
 * @returns Whether it was written.
 */
export function writeChatRow(
  sessionId: string,
  set: Pick<
    typeof sessionMetadata.$inferInsert,
    'lastTurnHeld' | 'lastTurnLimit' | 'lastTurnTeammates'
  >,
  what: string
): boolean {
  const handle = db;
  if (!handle) return false;
  try {
    handle.transaction(
      (tx) => {
        for (const id of chatKeys(sessionId)) {
          withinSessionBirthWrite(tx, id, undefined, (writer) =>
            writer
              .insert(sessionMetadata)
              .values({ sessionId: id, runtime: null, createdAt: new Date().toISOString(), ...set })
              .onConflictDoUpdate({ target: sessionMetadata.sessionId, set })
              .run()
          );
        }
      },
      { behavior: 'immediate' }
    );
    return true;
  } catch (err) {
    logger.warn(`[continuation-hold] could not record ${what}`, {
      sessionId: primaryOf(sessionId),
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Start a chat that continues another one on another runtime (ADR 261130-135004) held as that
 * chat is: its summary carries the old chat's words on, so a turn in it nobody newly asked for is
 * marked until the owner's own clean send, as it would be in the old chat, and a restart keeps it.
 * It keeps the old chat's other records too ({@link movedChatRecord}). Written in the move's transaction, beside its link. Unlike {@link noteTurnHold} it throws when
 * the old records cannot be read or the new ones written, so the move rolls back.
 *
 * @param tx - The move's transaction, which admitted this fresh destination.
 * @param fromId - The chat it continues.
 * @param toId - The new chat.
 * @param held - Whether the old chat holds words from outside (`chatHoldsOutsideText`).
 */
export function writeMovedChatHold(
  tx: DbTransaction,
  fromId: string,
  toId: string,
  held: boolean
): void {
  const stranger = chatHeldStrangerWords(fromId);
  const startsHeld = held || stranger;
  if (!db && startsHeld) throw new Error('The chat hold store is not wired.');
  const record: MovedChatRecord = {
    ...(stranger ? { bridgedSender: 'stranger' as const } : {}),
    ...movedChatRecord(fromId, { startsHeld }),
  };
  if (Object.keys(record).length === 0) return;
  const earlier = earlierHold(fromId);
  tx.insert(sessionMetadata)
    .values({
      sessionId: toId,
      runtime: null,
      createdAt: new Date().toISOString(),
      modelLaunchState: 'pending-v1',
      ...record,
    })
    .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: record })
    .run();
  if (record.lastTurnHeld === true) {
    remember(written, toId, { held: true, limit: record.lastTurnLimit ?? null, earlier });
  }
  if (stranger) strangers.add(toId);
}

/**
 * Save the old chat's records ({@link movedChatRecord}) on the fresh chat a room seat moves to, in
 * the transaction that moves the seat.
 *
 * @param tx - The seat move's transaction.
 * @param fromId - The seat's old chat.
 * @param toId - Its fresh chat.
 * @param opts.bridgedSender - `leave` for a fresh chat that starts with no summary of the old one:
 *   the sender record, which no turn clears, is not copied. The hold is.
 * @throws When the records cannot be read or saved, so the seat does not move.
 */
export function writeMovedSeatRecord(
  tx: DbTransaction,
  fromId: string,
  toId: string,
  opts: { bridgedSender?: 'leave' } = {}
): void {
  const { bridgedSender, ...held } = movedChatRecord(fromId);
  const record: MovedChatRecord =
    bridgedSender && opts.bridgedSender !== 'leave' ? { ...held, bridgedSender } : held;
  if (Object.keys(record).length === 0) return;
  withinSessionBirthWrite(tx, toId, undefined, (writer) =>
    writer
      .insert(sessionMetadata)
      .values({ sessionId: toId, runtime: null, createdAt: new Date().toISOString(), ...record })
      .onConflictDoUpdate({ target: sessionMetadata.sessionId, set: record })
      .run()
  );
}

/**
 * Save the old chat's records ({@link movedChatRecord}) on a copy of it, in one transaction.
 *
 * @param fromId - The chat that was copied.
 * @param toId - The copy.
 * @throws When the records cannot be read or saved.
 */
export function writeCopiedChatRecord(fromId: string, toId: string): void {
  db?.transaction((tx) => writeMovedSeatRecord(tx, fromId, toId), { behavior: 'immediate' });
}

/**
 * Whether a chat's latest turn was held, read under the chat's first id.
 * `false` when nothing is recorded, or when there is no database to record in
 * (tests, and nothing writes a hold there either); `true` when the record
 * cannot be read, since it may say held.
 *
 * @param sessionId - The chat.
 */
export function lastTurnHeld(sessionId: string): boolean {
  return turnHoldOf(sessionId).held;
}

/**
 * {@link lastTurnHeld}, with the limit the held turn started with (`null` when it is not known),
 * and whether an earlier process left it.
 *
 * @param sessionId - The chat.
 */
export function turnHoldOf(sessionId: string): TurnHold {
  const key = primaryOf(sessionId);
  const lost = unsaved.get(key);
  if (lost?.held === true) return { ...lost, limit: null };
  const cached = written.get(key);
  if (cached !== undefined) return lost === undefined ? cached : { ...cached, limit: null };
  if (!db) return { held: false, limit: null, earlier: false };
  try {
    const row = db
      .select({ held: sessionMetadata.lastTurnHeld, limit: sessionMetadata.lastTurnLimit })
      .from(sessionMetadata)
      .where(eq(sessionMetadata.sessionId, key))
      .get();
    const limit = lost === undefined ? (row?.limit ?? null) : null;
    return { held: row?.held === true, limit, earlier: row?.held === true };
  } catch (err) {
    logger.warn('[continuation-hold] could not read the turn hold; holding the turn', {
      sessionId: key,
      err: err instanceof Error ? err.message : String(err),
    });
    return { held: true, limit: null, earlier: true };
  }
}

/**
 * The key limit a chat's rows keep, under every id it answers to; a turn's own that is still to be
 * saved comes first. `undefined` when none is kept, when what is kept is text that cannot be parsed
 * ({@link keyLimitOf}), or with no database; the runtime's default only when the read itself fails.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function storedKeyLimitOf(sessionId: string): TurnPermissionCeiling | undefined {
  const waiting = keyLimitOf(unsaved.get(primaryOf(sessionId))?.limit ?? null);
  if (waiting !== undefined || !db) return waiting;
  try {
    return db
      .select({ limit: sessionMetadata.lastTurnLimit })
      .from(sessionMetadata)
      .where(inArray(sessionMetadata.sessionId, chatKeys(sessionId)))
      .all()
      .map((row) => keyLimitOf(row.limit))
      .reduce(joinCeilings, undefined);
  } catch (err) {
    logger.warn('[continuation-hold] could not read the chat’s key limit; holding the turn', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return 'runtime-default';
  }
}

/** The limit of a held turn this process has no note of: the row's key limit beside the hold. */
function heldLimitOf(sessionId: string): string | null {
  const kept = storedKeyLimitOf(sessionId);
  return kept === undefined ? null : storedLimitOf(joinCeilings('runtime-default', kept));
}

/** Whether an earlier process left a chat held, with no free turn since. */
function earlierHold(sessionId: string): boolean {
  return turnHoldOf(sessionId).earlier;
}

/** When this process started: a chat row older than this has history this process never saw. */
const PROCESS_STARTED_AT = Date.now();

/**
 * Whether a chat may hold history this process never kept the sources of (spec `fewer-asks`
 * §8.2): this process wrote its hold, its row holds one, its row is older than this process, or it
 * has no row at all. Only a chat born in this process, with no turn recorded, has none. `true`
 * when the record cannot be read; `false` with no database, where nothing records a chat either.
 *
 * @param sessionId - The chat.
 */
export function chatRanBefore(sessionId: string): boolean {
  if (written.has(primaryOf(sessionId))) return true;
  const handle = db;
  if (!handle) return false;
  try {
    const rows = chatKeys(sessionId).flatMap((key) => {
      const row = handle
        .select({ held: sessionMetadata.lastTurnHeld, createdAt: sessionMetadata.createdAt })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, key))
        .get();
      return row ? [row] : [];
    });
    if (rows.length === 0) return true;
    return rows.some((row) => {
      const born = Date.parse(row.createdAt);
      return row.held !== null || !(born >= PROCESS_STARTED_AT);
    });
  } catch {
    return true;
  }
}
