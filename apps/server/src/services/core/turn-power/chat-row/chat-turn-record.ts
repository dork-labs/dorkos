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
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import type {
  MessageOpts,
  TeammateOrigin,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';
import { logger } from '../../../../lib/logger.js';
import {
  chatKeys,
  noteBridgedSender,
  noteTurnHold,
  setContinuationHoldDb,
  writeChatRow,
} from '../continuation-hold.js';
import { parseTeammates } from './merged-holds.js';

let db: Db | undefined;

/** What this process last wrote per chat, so an unchanged answer writes nothing. */
const written = new Map<string, string | null>();

/** How many chats the write cache remembers; the oldest go first. */
const WRITTEN_MAX = 10_000;

/**
 * Hand over (or clear) the database a chat's turn record is kept in: the hold's too.
 *
 * @param handle - The consolidated database; `undefined` clears it.
 */
export function setChatTurnRecordDb(handle: Db | undefined): void {
  setContinuationHoldDb(handle);
  db = handle;
  written.clear();
}

/**
 * Keep what one turn leaves on its chat's row. A turn a continuation's hold clamped read no new
 * words, so it leaves the hold and the bridged-sender record as the last real turn gave them
 * (DOR-3203, DOR-4593); its teammates are what it carried, so it writes those.
 *
 * @param sessionId - The id the turn was sent under.
 * @param level - The level the turn runs at.
 * @param opts - The turn's options.
 */
export function noteChatTurn(
  sessionId: string,
  level: TurnPermissionLevel,
  opts: MessageOpts | undefined
): void {
  if (opts?.continuationHold !== true) {
    noteTurnHold(sessionId, level.outsider === true);
    noteBridgedSender(sessionId, {
      marked: level.outsider === true,
      bridged: opts?.turnStarter === 'telegram' || opts?.turnStarter === 'slack',
    });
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
    written.delete(id);
    written.set(id, value);
  }
  while (written.size > WRITTEN_MAX) written.delete(written.keys().next().value as string);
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
