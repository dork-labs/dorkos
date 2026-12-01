/**
 * What a room turn put in front of a reader, saved by the run chain that wrote
 * it, and the room line keyed on that chain (spec `turns-survive-restarts`
 * §3.10, §6.4; T10b-2).
 *
 * A turn answers by posting, by a reaction that landed, or by an accepted
 * private message from its chat. Each is stamped here with the chain of the
 * turn's run, so whether a turn answered is read from what it did, not from
 * marks kept in the process that ran it: a line the next boot writes after a
 * restart reads the same facts the turn's frame would have. Read by chain, so a
 * post in a first attempt counts for the attempt that continues it.
 *
 * @module services/rooms/turn-answers/turn-answers
 */
import { and, eq, ne, roomEntries, roomTurnAnswers, type Db, type DbTransaction } from '@dorkos/db';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import { toEntry } from '../room-rows.js';

/** How a turn answered; `settled` records that its frame decided the line. */
export type TurnAnswerHow = 'post' | 'reaction' | 'private' | 'settled';

/** One answer to stamp. */
export interface TurnAnswerStamp {
  chainId: string;
  roomId: string;
  authorId: string;
  how: TurnAnswerHow;
  /** The entry posted, the entry reacted to, or the private message. */
  refId: string;
}

/** The prefix of a turn's line key. */
export const ROOM_OUTCOME_PREFIX = 'room-outcome:';

/** The key a turn's after-turn line is written under: one per chain. */
export function roomOutcomeKey(chainId: string): string {
  return `${ROOM_OUTCOME_PREFIX}${chainId}`;
}

/** The room's answer stamps and its keyed lines, on the room store's database. */
export class RoomTurnAnswers {
  constructor(private readonly db: Db) {}

  /**
   * Save that a chain's turn answered. A repeat is one row.
   *
   * @param stamp - What answered.
   * @param tx - The transaction the answer itself is written in, when it has one.
   */
  stamp(stamp: TurnAnswerStamp, tx?: DbTransaction): void {
    (tx ?? this.db)
      .insert(roomTurnAnswers)
      .values({ ...stamp, createdAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
  }

  /**
   * Whether any attempt of a chain answered, in any of the three ways.
   *
   * @param chainId - The run chain.
   */
  answered(chainId: string): boolean {
    const row = this.db
      .select({ chainId: roomTurnAnswers.chainId })
      .from(roomTurnAnswers)
      .where(and(eq(roomTurnAnswers.chainId, chainId), ne(roomTurnAnswers.how, 'settled')))
      .get();
    return row !== undefined;
  }

  /**
   * Whether the turn's frame decided a chain's line (`settled`): written, or none.
   *
   * @param chainId - The run chain.
   */
  settled(chainId: string): boolean {
    const row = this.db
      .select({ chainId: roomTurnAnswers.chainId })
      .from(roomTurnAnswers)
      .where(and(eq(roomTurnAnswers.chainId, chainId), eq(roomTurnAnswers.how, 'settled')))
      .get();
    return row !== undefined;
  }

  /** Every chain with saved answers. */
  chains(): string[] {
    return this.db
      .selectDistinct({ chainId: roomTurnAnswers.chainId })
      .from(roomTurnAnswers)
      .all()
      .map((row) => row.chainId);
  }

  /**
   * Forget a chain's stamps once its line is settled: nothing reads them after.
   *
   * @param chainId - The run chain.
   */
  forget(chainId: string): void {
    this.db.delete(roomTurnAnswers).where(eq(roomTurnAnswers.chainId, chainId)).run();
  }

  /**
   * The entry written under a key in one room, if one was.
   *
   * @param roomId - The room.
   * @param sourceKey - The key, e.g. {@link roomOutcomeKey}.
   */
  entryByKey(roomId: string, sourceKey: string): RoomEntry | null {
    const row = this.db
      .select()
      .from(roomEntries)
      .where(and(eq(roomEntries.roomId, roomId), eq(roomEntries.sourceKey, sourceKey)))
      .get();
    return row ? toEntry(row) : null;
  }
}
