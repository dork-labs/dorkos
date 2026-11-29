/**
 * The room's promise to a person while an agent works on their message
 * (DOR-2823): the 👀 receipt that shows somebody has it. A busy launch is no
 * longer tried again here: from T10b it is a waiting run, which waits its turn
 * and survives a restart (`room-trigger/waiting-runs.ts`).
 *
 * Receipts live in memory, like the claims they describe. A restart could leave
 * one standing, so the room clears agents' recent 👀 at boot
 * (`ReactionStore.clearRecentAgentReactions`), which it can do because agents
 * may no longer put 👀 on anything themselves.
 *
 * @module server/services/rooms/receipts/turn-receipts
 */
import { ROOM_RECEIPT_EMOJI, type RoomEntry } from '@dorkos/shared/room-schemas';
import { logger } from '../../../lib/logger.js';
import { agentKey } from '../room-claims.js';
import type { ReactionStore } from '../reactions/reaction-store.js';

/**
 * Clear the receipts a restart left standing: nothing they described is still
 * running. A day back is enough, since no room turn outlives the late-reply
 * ceiling. Run once at boot.
 *
 * @param reactions - The room reaction store.
 */
export function clearStaleReceipts(
  reactions: Pick<ReactionStore, 'clearRecentAgentReactions'>
): void {
  const stale = reactions.clearRecentAgentReactions(ROOM_RECEIPT_EMOJI, 24 * 60 * 60_000);
  if (stale.length > 0) {
    logger.info('[rooms] cleared receipts a restart left standing', { count: stale.length });
  }
}

/** What {@link TurnReceipts} reads and writes through. */
export interface TurnReceiptsDeps {
  /**
   * Put the 👀 receipt on a message for an agent, or take it off. Absent in a
   * harness without reactions, which then shows no receipts at all.
   */
  markReceipt?(roomId: string, entryId: string, authorId: string, on: boolean): void;
}

/** Runs a receipt write, logging rather than throwing: a receipt is a courtesy. */
function tryMark(write: () => void, roomId: string, entryId: string, on: boolean): void {
  try {
    write();
  } catch (err) {
    logger.warn(
      `[rooms] could not ${on ? 'put the receipt on' : 'take the receipt off'} a message`,
      {
        roomId,
        entryId,
        error: err instanceof Error ? err.message : String(err),
      }
    );
  }
}

/** The 👀 receipts standing in every room. */
export class TurnReceipts {
  /** The receipts standing for each `(room, agent)` key: entry id to its `seq`. */
  private readonly standing = new Map<
    string,
    { roomId: string; authorId: string; entries: Map<string, number> }
  >();

  constructor(private readonly deps: TurnReceiptsDeps) {}

  /**
   * Put the 👀 receipt on a person's message for one picked agent.
   *
   * @param roomId - The room.
   * @param entry - The person's message.
   * @param authorId - The agent picked to answer it.
   */
  mark(roomId: string, entry: RoomEntry, authorId: string): void {
    const write = this.deps.markReceipt;
    if (!write) return;
    const key = agentKey(roomId, authorId);
    const standing = this.standing.get(key) ?? { roomId, authorId, entries: new Map() };
    standing.entries.set(entry.id, entry.seq);
    this.standing.set(key, standing);
    tryMark(() => write(roomId, entry.id, authorId, true), roomId, entry.id, true);
  }

  /**
   * Take one message's receipt off for one agent. Its retry count stays: only
   * {@link forgetRetry} ends that, so a release racing a retry never resets it.
   *
   * @param roomId - The room.
   * @param authorId - The agent.
   * @param entryId - The message.
   */
  clear(roomId: string, authorId: string, entryId: string): void {
    const key = agentKey(roomId, authorId);
    const standing = this.standing.get(key);
    if (!standing?.entries.has(entryId)) return;
    standing.entries.delete(entryId);
    if (standing.entries.size === 0) this.standing.delete(key);
    const write = this.deps.markReceipt;
    if (write) tryMark(() => write(roomId, entryId, authorId, false), roomId, entryId, false);
  }

  /**
   * Take one agent's receipts off, up to and including `upToSeq`. A message the
   * room is still waiting on a busy agent for keeps its receipt, unless the
   * agent has read it since, which answers it and cancels the retry.
   *
   * @param key - The `(room, agent)` key.
   * @param upToSeq - The newest message whose receipt comes off.
   */
  clearUpTo(key: string, upToSeq: number): void {
    const standing = this.standing.get(key);
    if (!standing) return;
    for (const [entryId, seq] of standing.entries) {
      if (seq > upToSeq) continue;
      this.clear(standing.roomId, standing.authorId, entryId);
    }
  }
}
