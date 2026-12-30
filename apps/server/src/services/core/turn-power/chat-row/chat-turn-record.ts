/**
 * What a chat's latest turn leaves on the chat's row, for the turns that later pick the chat up
 * on their own (a sign-in resume, an account's resume, a wake for work a restart cut short): the
 * hold (`continuation-hold.ts`), whose words a bridged chat holds, and, since DOR-5752, the
 * teammates whose room turns started the chain the turn ran in.
 *
 * The teammate mark lived only in this process's memory (`turn-levels.ts`), so after a restart
 * such a turn fell back to the chat's hold alone and ran outside the teammate's limit and meter.
 * It is now kept on the row like the hold, and {@link storedTeammatesOf} is what a wake reads when
 * this process recorded no turn on the chat (`carry-on-ceiling.ts`).
 *
 * Written on every turn the seam records, a continuation's too, and again when a running turn
 * reads a teammate's words, so the row says what the latest turn carried, as the memory record
 * does; and only when the answer changes, so an ordinary turn adds no write. A read the store
 * cannot answer holds the wake to the runtime's default: nothing here can say whose limit it was.
 *
 * @module services/core/turn-power/chat-row/chat-turn-record
 */
import { eq, inArray, sessionMetadata, type Db } from '@dorkos/db';
import type {
  AgentRuntime,
  MessageOpts,
  TeammateOrigin,
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import {
  joinCeilings,
  parseTeammates,
  remember,
  storedLimitOf,
  WRITTEN_MAX,
} from '@dorkos/shared/merged-holds';
import { levelOfMode, mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import { logger } from '../../../../lib/logger.js';
import {
  chatKeys,
  holdWithNoLimit,
  lastTurnHeld,
  noteBridgedSender,
  noteTurnHold,
  noteTurnLimit,
  setContinuationHoldDb,
  writeChatRow,
} from '../continuation-hold.js';
import type { TurnMarks } from '../turn-marks.js';

let db: Db | undefined;

/** What this process last wrote per chat, so an unchanged answer writes nothing. */
const written = new Map<string, string | null>();

/**
 * Chats whose row a turn on another computer gave teammates since the last turn here, the oldest
 * dropped first: a chat that only runs elsewhere is never cleared by a turn here.
 */
const raisedElsewhere = new Set<string>();

/** Whether one was dropped, so a chat not among them may still be one. */
let raisedDropped = false;

/** Note one chat id in {@link raisedElsewhere}. */
function noteRaisedElsewhere(id: string): void {
  raisedElsewhere.delete(id);
  raisedElsewhere.add(id);
  if (raisedElsewhere.size <= WRITTEN_MAX) return;
  raisedElsewhere.delete(raisedElsewhere.values().next().value!);
  raisedDropped = true;
}

/**
 * The limit of the API key behind a chat's latest turn, where that turn ran on another computer
 * since the last one here; `null` when no key below Full autonomy started it.
 */
const keyLimits = new Map<string, TurnPermissionCeiling | null>();

/** Whether one was dropped, so only the row says what a chat not among them has. */
let keyLimitDropped = false;

/** Note one chat id's limit in {@link keyLimits}, the oldest dropped first. */
function noteKeyLimit(id: string, limit: TurnPermissionCeiling | null): void {
  if (!keyLimits.has(id) && keyLimits.size >= WRITTEN_MAX) keyLimitDropped = true;
  remember(keyLimits, id, limit);
}

/**
 * Hand over (or clear) the database a chat's turn record is kept in: the hold's too.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setChatTurnRecordDb(handle: Db | undefined): void {
  setContinuationHoldDb(handle);
  db = handle;
  written.clear();
  raisedElsewhere.clear();
  raisedDropped = false;
  keyLimits.clear();
  keyLimitDropped = false;
}

/**
 * What a start held its turn to beside its ceiling: the power it ran at, when the start named a
 * mode of its own (a schedule's, a relay delivery's) or was unattended. A turn that picks the chat
 * up names no mode, so the level this one ran at is kept for it.
 * The runtime's default when the mode cannot be read; `undefined` when nothing was held back.
 */
function startHeldTo(
  runtime: AgentRuntime | undefined,
  level: TurnPermissionLevel,
  opts: MessageOpts | undefined
): TurnPermissionBound | undefined {
  const mode = opts?.permissionMode;
  if (mode === undefined && opts?.unattended !== true) return undefined;
  if (mode !== undefined) {
    try {
      const declared = runtime?.getCapabilities().permissionModes;
      if (!declared || levelOfMode(declared, mode) === undefined) return 'runtime-default';
    } catch {
      return 'runtime-default';
    }
  }
  const { outsider: _outsider, teammate: _teammate, ...power } = level;
  return power.asks === 'never' && power.reach === 'everything' ? undefined : power;
}

/**
 * Keep what one turn leaves on its chat's row. A turn a continuation's hold clamped read no new
 * words, so it leaves the hold and the bridged-sender record as the last real turn gave them
 * (DOR-3203, DOR-4593); its teammates are what it carried, so it writes those. Its limit is kept in
 * memory, for a read of its own midway. A marked one in a chat with no hold (a room moved the turn
 * to a new chat) leaves its hold there.
 *
 * @param sessionId - The id the turn was sent under.
 * @param level - The level the turn runs at.
 * @param opts - The turn's options.
 * @param runtime - The runtime it runs on, whose modes say what a mode the start named allows.
 */
export function noteChatTurn(
  sessionId: string,
  level: TurnPermissionLevel,
  opts: MessageOpts | undefined,
  runtime?: AgentRuntime
): void {
  for (const id of chatKeys(sessionId)) keyLimits.delete(id);
  noteTurnLimit(
    sessionId,
    storedLimitOf(opts?.permissionCeiling, startHeldTo(runtime, level, opts))
  );
  if (opts?.continuationHold !== true) {
    noteTurnHold(sessionId, level.outsider === true);
    noteBridgedSender(sessionId, {
      marked: level.outsider === true,
      bridged: opts?.turnStarter === 'telegram' || opts?.turnStarter === 'slack',
    });
  } else if (level.outsider === true && !lastTurnHeld(sessionId)) {
    noteTurnHold(sessionId, true);
  }
  noteChatTeammates(sessionId, level.teammate);
}

/**
 * Keep the teammates of a chat's latest turn under every id it answers to: at its start, and
 * again when the running turn reads a teammate's words mid-turn (`markRunningTurn`, DOR-3398), so
 * the row says what the turn carried by its end. Never throws.
 *
 * @param sessionId - The id the turn was sent under.
 * @param teammates - The turn's teammates now; `undefined` for none.
 */
export function noteChatTeammates(
  sessionId: string,
  teammates: readonly TeammateOrigin[] | undefined
): void {
  if (!db) return;
  const value = teammates === undefined ? null : JSON.stringify(teammates);
  if (written.has(sessionId) && written.get(sessionId) === value) return;
  if (!writeChatRow(sessionId, { lastTurnTeammates: value }, 'the turn’s teammates')) return;
  // Every id the row was written under now holds it, so a turn under another id is not skipped.
  for (const id of chatKeys(sessionId)) {
    remember(written, id, value);
    raisedElsewhere.delete(id);
  }
}

/**
 * Add what a turn on another computer carried to its chat's row (W17), under every id the chat
 * answers to, in the caller's transaction when one is open. A held one reads as the runtime's
 * default, with the limit of the API key behind it beside that. Nothing this process remembers writing is trusted after: the
 * caller's transaction may be undone. A row that exists is changed as it is, whatever its birth
 * still waits for ({@link writeChatRow} would refuse it, each time).
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param marks - The marks to add.
 * @param keyLimit - The whole key limit the chat then has, when one is to be kept.
 * @returns Whether they were written. Never throws.
 */
export function raiseChatRow(
  sessionId: string,
  marks: TurnMarks,
  keyLimit?: TurnPermissionCeiling
): boolean {
  const handle = db;
  const set: Parameters<typeof writeChatRow>[1] = {};
  if (marks.outsider === true || keyLimit !== undefined) {
    const held = marks.outsider === true || lastTurnHeld(sessionId);
    holdWithNoLimit(sessionId, held);
    if (held) set.lastTurnHeld = true;
    set.lastTurnLimit = keyLimit === undefined ? null : limitElsewhere(held, keyLimit);
  }
  if (keyLimit !== undefined) {
    for (const id of chatKeys(sessionId)) noteKeyLimit(id, keyLimit);
  }
  const kept = marks.teammate === undefined ? undefined : storedTeammatesOf(sessionId);
  // A record that cannot be read stays as it is: it already holds every later start.
  if (marks.teammate !== undefined && kept !== TEAMMATES_UNREADABLE) {
    for (const id of chatKeys(sessionId)) {
      written.delete(id);
      noteRaisedElsewhere(id);
    }
    set.lastTurnTeammates = JSON.stringify(mergeTeammateOrigins(kept, marks.teammate));
  }
  if (Object.keys(set).length === 0) return true;
  if (!handle) return false;
  try {
    const ids = chatKeys(sessionId);
    const { changes } = handle
      .update(sessionMetadata)
      .set(set)
      .where(inArray(sessionMetadata.sessionId, ids))
      .run();
    return changes === ids.length || writeChatRow(sessionId, set, 'a turn’s marks');
  } catch (err) {
    logger.warn('[chat-turn-record] could not add a turn’s marks', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** A key's limit as the row keeps it after a turn elsewhere, beside the hold when there is one. */
function limitElsewhere(held: boolean, keyLimit: TurnPermissionCeiling | undefined): string {
  return storedLimitOf(held ? joinCeilings('runtime-default', keyLimit) : keyLimit);
}

/**
 * The key limit a turn on another computer left on a chat since the last turn here: `null` when
 * that turn had none, `undefined` when none is known since this process started. `'unknown'` once
 * this process has dropped the note of some chat: this one may be it, so its row says
 * (`storedKeyLimitOf`).
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function keyLimitElsewhere(
  sessionId: string
): TurnPermissionCeiling | null | undefined | 'unknown' {
  const id = chatKeys(sessionId).find((key) => keyLimits.has(key));
  if (id !== undefined) return keyLimits.get(id);
  return keyLimitDropped ? 'unknown' : undefined;
}

/**
 * Replace a chat's key limit with that of a turn that started on another computer, as a turn here
 * does ({@link noteChatTurn}). The hold stays as it is. Never throws.
 *
 * @param sessionId - The chat, by any id it answers to.
 * @param keyLimit - The turn's key limit; `undefined` for none.
 */
export function replaceKeyLimit(
  sessionId: string,
  keyLimit: TurnPermissionCeiling | undefined
): void {
  for (const id of chatKeys(sessionId)) noteKeyLimit(id, keyLimit ?? null);
  const held = lastTurnHeld(sessionId);
  noteTurnLimit(sessionId, limitElsewhere(held, keyLimit));
  noteTurnHold(sessionId, held);
}

/**
 * Whether a chat's row holds teammates a turn on another computer brought since the last turn
 * here, which this process's own record of the chat's turns does not know of (W18). `'unknown'`
 * once this process has dropped the note of some chat: this one may be it.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function teammatesRaisedElsewhere(sessionId: string): boolean | 'unknown' {
  if (chatKeys(sessionId).some((id) => raisedElsewhere.has(id))) return true;
  return raisedDropped ? 'unknown' : false;
}

/**
 * What a wake reads when its chat's kept teammates cannot be read: the hold, the strict answer,
 * since nothing here can say whose limit it was.
 */
export const TEAMMATES_UNREADABLE = 'unreadable';

/**
 * The teammates the chat's latest turn carried, as its rows keep them: every origin any id the
 * chat answers to holds, so a row a rename left behind adds a limit and never takes one away.
 * `undefined` when none is kept or with no database; {@link TEAMMATES_UNREADABLE} when the record
 * cannot be read.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function storedTeammatesOf(
  sessionId: string
): readonly TeammateOrigin[] | typeof TEAMMATES_UNREADABLE | undefined {
  const handle = db;
  if (!handle) return undefined;
  try {
    let teammates: readonly TeammateOrigin[] | undefined;
    for (const key of chatKeys(sessionId)) {
      const row = handle
        .select({ teammates: sessionMetadata.lastTurnTeammates })
        .from(sessionMetadata)
        .where(eq(sessionMetadata.sessionId, key))
        .get();
      if (row?.teammates == null) continue;
      const kept = parseTeammates(row.teammates);
      if (kept === undefined) throw new Error('The stored teammates are unreadable.');
      teammates = mergeTeammateOrigins(teammates, kept);
    }
    return teammates;
  } catch (err) {
    logger.warn('[chat-turn-record] could not read the turn’s teammates; holding the turn', {
      sessionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return TEAMMATES_UNREADABLE;
  }
}
