/**
 * The saved links between a chat and the chats that continue it on another
 * runtime (ADR `261130-135004`, spec `chat-continues-on-another-runtime` §5).
 *
 * One row per new chat (`chat_links`). A move saves the summary of the old
 * chat on the row as the new chat's seed, taken once ({@link ChatLinkStore.takeSeed}):
 * a person's first message there takes it in the transaction that saves it,
 * and an automatic move (`account_out`, DOR-5190) in the transaction that moves
 * the agent's waiting run into the new chat.
 *
 * @module services/session/fleet/chat-link-store
 */
import {
  and,
  chatLinks,
  count,
  desc,
  eq,
  isNotNull,
  isNull,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  type ChatLinkRow,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { SEED_CONTEXT_MAX_LENGTH } from '@dorkos/shared/schemas';
import { primaryOf, queueKeyOf } from '../resolution/session-key-registry.js';
import type { ContinuationBirthWriteContext } from '../../core/runtime-seam/session-birth-write.js';

/** A new chat's link, as the move writes it. */
export type NewChatLink = Omit<ChatLinkRow, 'seed' | 'seedTakenBy'> & { seed: string | null };

/** A seed taken for a new chat's first message, and the runtime it was saved for. */
export interface TakenSeed {
  seedContext: string;
  runtime: string;
}

/** What a chat's links say about it: where it came from, and where it went. */
export interface ChatLinkLines {
  /** The chat this one continues, when it continues one. */
  continuedFrom?: ChatLinkRow;
  /** The newest chat that continues this one, and how many others do. */
  continuedOn?: { link: ChatLinkRow; more: number };
}

/** Cut a seed to what a turn's seed may hold, marking the cut. */
function capped(seed: string | null): string | null {
  if (seed === null || seed.length <= SEED_CONTEXT_MAX_LENGTH) return seed;
  return `${seed.slice(0, SEED_CONTEXT_MAX_LENGTH - 1)}…`;
}

/** The chat links, bound to the installation database. */
export class ChatLinkStore {
  /**
   * Bind the store.
   *
   * @param db - The installation database.
   */
  constructor(private readonly db: Db) {}

  /**
   * Write a new chat's link inside the caller's transaction, the one that
   * writes the new chat's first row. The seed is capped here, whoever built it.
   *
   * @param tx - The caller's transaction.
   * @param link - The link.
   */
  insertWithin(tx: DbTransaction, link: NewChatLink): void {
    tx.insert(chatLinks)
      .values({ ...link, seed: capped(link.seed) })
      .run();
  }

  /**
   * Save a fresh destination's link and any carried settings or hold in one transaction.
   * A move with no first metadata insert keeps its birth reservation with the link.
   *
   * @param link - The link, with the seed when a person's move saves one.
   * @param firstSave - Writes the new chat's settings and any carried hold in this transaction.
   */
  saveMove(link: NewChatLink, firstSave: (tx: DbTransaction) => void): void {
    this.db.transaction(
      (tx) => {
        const id = link.toSessionId;
        if (
          id === link.fromSessionId ||
          primaryOf(id) !== id ||
          queueKeyOf(id) !== id ||
          tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get() ||
          tx
            .select()
            .from(sessionNativeBindings)
            .where(eq(sessionNativeBindings.sessionId, id))
            .get() ||
          tx
            .select()
            .from(sessionBirthAllocations)
            .where(eq(sessionBirthAllocations.sessionId, id))
            .get() ||
          tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, id)).get()
        ) {
          throw new Error('The continuation destination already exists.');
        }
        firstSave(tx);
        this.insertWithin(tx, link);
        if (!tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get()) {
          tx.insert(sessionBirthAllocations)
            .values({
              sessionId: id,
              createdAt: link.createdAt,
              version: 1,
              sourceKind: 'internal',
              internalSource: { kind: 'server-mint', owner: 'carry-over', mintedSessionId: id },
            })
            .run();
        }
      },
      { behavior: 'immediate' }
    );
  }

  /** Observe only the reservation minted by a new move; legacy links never acquire one. */
  pendingBirth(sessionId: string): ContinuationBirthWriteContext | undefined {
    const allocation = this.db
      .select()
      .from(sessionBirthAllocations)
      .where(eq(sessionBirthAllocations.sessionId, sessionId))
      .get();
    const source = allocation?.internalSource;
    if (
      allocation?.sourceKind === 'internal' &&
      source?.kind === 'server-mint' &&
      source.owner === 'carry-over' &&
      source.mintedSessionId === sessionId
    ) {
      return { kind: 'continuation-link', sessionId, allocationCreatedAt: allocation.createdAt };
    }
  }

  /**
   * Take a new chat's saved seed, once: it is cleared in the same transaction
   * that reads it. Called by the turn port inside the transaction that saves
   * the chat's first message, so two first messages at once take it once, and
   * the seed is either still here or in that message's saved start.
   *
   * @param sessionId - The chat a first message is for.
   * @param runId - The run that message is saved as.
   * @returns The seed and the runtime it was saved for, or `undefined` when none waits.
   */
  takeSeed(sessionId: string, runId: string): TakenSeed | undefined {
    // Nested in the caller's transaction it is a savepoint: the read and the
    // clear hold the same write lock, so no other message reads between them.
    return this.db.transaction((tx) => {
      const row = tx
        .select({ seed: chatLinks.seed, runtime: chatLinks.toRuntime })
        .from(chatLinks)
        .where(and(eq(chatLinks.toSessionId, sessionId), isNotNull(chatLinks.seed)))
        .get();
      if (!row?.seed) return undefined;
      tx.update(chatLinks)
        .set({ seed: null, seedTakenBy: runId })
        .where(eq(chatLinks.toSessionId, sessionId))
        .run();
      return { seedContext: row.seed, runtime: row.runtime };
    });
  }

  /**
   * Put a taken seed back, for a first message cancelled before its turn.
   * Only the run that took it can: a run carrying a seed of its own puts
   * nothing on the link.
   *
   * @param sessionId - The new chat.
   * @param runId - The cancelled run.
   * @param seed - The seed it carried.
   */
  returnSeed(sessionId: string, runId: string, seed: string): void {
    this.db
      .update(chatLinks)
      .set({ seed: capped(seed), seedTakenBy: null })
      .where(
        and(
          eq(chatLinks.toSessionId, sessionId),
          eq(chatLinks.seedTakenBy, runId),
          isNull(chatLinks.seed)
        )
      )
      .run();
  }

  /**
   * The newest chat an automatic move made from this chat that has not started
   * yet: its link still holds the seed for its first turn (DOR-5190). A move
   * that meets one goes on in that chat rather than making a second.
   *
   * @param fromSessionId - The chat the work moved from.
   */
  unstartedMoveFrom(fromSessionId: string): ChatLinkRow | undefined {
    return this.db
      .select()
      .from(chatLinks)
      .where(
        and(
          eq(chatLinks.fromSessionId, fromSessionId),
          eq(chatLinks.why, 'account_out'),
          isNotNull(chatLinks.seed)
        )
      )
      .orderBy(desc(chatLinks.createdAt))
      .limit(1)
      .get();
  }

  /**
   * The newest automatic move made from this chat, started or not (DOR-5190):
   * where an agent's work sent to it goes on.
   *
   * @param fromSessionId - The chat the work moved from.
   */
  newestAccountMoveFrom(fromSessionId: string): ChatLinkRow | undefined {
    return this.db
      .select()
      .from(chatLinks)
      .where(and(eq(chatLinks.fromSessionId, fromSessionId), eq(chatLinks.why, 'account_out')))
      .orderBy(desc(chatLinks.createdAt))
      .limit(1)
      .get();
  }

  /**
   * The chat a chat's automatic moves lead to, following each chat's newest
   * `account_out` link forward (DOR-5190). A person's own move (`why = 'person'`)
   * is never followed: the old chat stays theirs to write in. Refused when the
   * links lead back to a chat already passed, or past `maxHops`.
   *
   * @param sessionId - The chat a run was sent to.
   * @param maxHops - How many moves it follows at most.
   * @returns The landing chat and how many moves led there, or the refusal.
   */
  followAccountMoves(
    sessionId: string,
    maxHops: number
  ): { sessionId: string; hops: number } | { refused: 'link_loop' | 'too_many_hops' } {
    const passed = new Set([sessionId]);
    let at = sessionId;
    for (let hops = 0; ; hops++) {
      const next = this.newestAccountMoveFrom(at)?.toSessionId;
      if (next === undefined) return { sessionId: at, hops };
      if (passed.has(next)) return { refused: 'link_loop' };
      if (hops === maxHops) return { refused: 'too_many_hops' };
      passed.add(next);
      at = next;
    }
  }

  /**
   * The link that makes `sessionId` a new chat, if it is one.
   *
   * @param sessionId - The chat.
   */
  linkTo(sessionId: string): ChatLinkRow | undefined {
    return this.db.select().from(chatLinks).where(eq(chatLinks.toSessionId, sessionId)).get();
  }

  /**
   * What a chat's lines say: the chat it continues, and the newest chat that
   * continues it with a count of the rest.
   *
   * @param sessionId - The chat.
   */
  linesFor(sessionId: string): ChatLinkLines {
    const continuedFrom = this.linkTo(sessionId);
    const newest = this.db
      .select()
      .from(chatLinks)
      .where(eq(chatLinks.fromSessionId, sessionId))
      .orderBy(desc(chatLinks.createdAt))
      .limit(1)
      .get();
    const total = newest
      ? (this.db
          .select({ value: count() })
          .from(chatLinks)
          .where(eq(chatLinks.fromSessionId, sessionId))
          .get()?.value ?? 1)
      : 0;
    return {
      ...(continuedFrom ? { continuedFrom } : {}),
      ...(newest ? { continuedOn: { link: newest, more: total - 1 } } : {}),
    };
  }
}

/**
 * Carry a chat's links onto its new id inside the caller's transaction, on
 * both sides: as the new chat a link names, and as the old chat a later link
 * continues (a person can continue a new chat before it has sent anything).
 * Called wherever a chat's usage-limit row moves, so the two never part.
 *
 * @param tx - The caller's transaction.
 * @param fromId - The id the chat had.
 * @param toId - The id the chat is now known by.
 */
export function rekeyChatLinksWithin(tx: DbTransaction, fromId: string, toId: string): void {
  if (fromId === toId) return;
  const held = tx.select().from(chatLinks).where(eq(chatLinks.toSessionId, toId)).get();
  // A chat has one link that made it: the one already under the new id stands.
  if (held) tx.delete(chatLinks).where(eq(chatLinks.toSessionId, fromId)).run();
  else
    tx.update(chatLinks).set({ toSessionId: toId }).where(eq(chatLinks.toSessionId, fromId)).run();
  tx.update(chatLinks)
    .set({ fromSessionId: toId })
    .where(eq(chatLinks.fromSessionId, fromId))
    .run();
}

let sharedStore: ChatLinkStore | undefined;

/**
 * Wire the process-wide store (startup), or clear it (tests).
 *
 * @param store - The store, or `undefined` to clear it.
 */
export function setChatLinkStore(store: ChatLinkStore | undefined): void {
  sharedStore = store;
}

/** The process-wide store, or `undefined` when none is wired. */
export function getChatLinkStore(): ChatLinkStore | undefined {
  return sharedStore;
}
