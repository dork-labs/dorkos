/**
 * The same-room reply rule, as the rooms layer asks it (spec `fewer-asks` §8.2.1): a marked
 * turn's post into room R goes without a card only when every source its chat ever took outside
 * words from is R's own words. The rule itself lives with the marks (`core/turn-power/marks-from.ts`);
 * startup hands it in here, so the rooms layer imports no turn-power code for it.
 *
 * Fails closed: until startup sets it, and whenever it throws, nothing passes and the card stays.
 *
 * @module server/services/rooms/limits/own-room-reply
 */

/** The rule, as startup hands it in. */
export interface OwnRoomReplyCheck {
  /** Whether the post may go without a card; writes the `own-room-reply` row when it may. */
  allow(sessionId: string, agentPath: string | undefined, roomId: string): boolean;
  /** The same answer, read only: for a decision made before anything posts. */
  wouldAllow(sessionId: string, agentPath: string | undefined, roomId: string): boolean;
}

let check: OwnRoomReplyCheck | undefined;

/**
 * Set the rule, or `undefined` to take it away. Called once at startup.
 *
 * @param next - The rule.
 */
export function setOwnRoomReplyCheck(next: OwnRoomReplyCheck | undefined): void {
  check = next;
}

/**
 * Whether a marked turn's post into this room may go without a card by the same-room reply rule.
 *
 * @param sessionId - The chat whose words the post carries.
 * @param agentPath - The posting agent's home, from its verified identity.
 * @param roomId - The room the post goes to.
 * @param posting - `false` to decide without writing the record, before anything posts.
 */
export function ownRoomReplyAllowed(
  sessionId: string,
  agentPath: string | undefined,
  roomId: string,
  posting = true
): boolean {
  if (check === undefined) return false;
  try {
    return posting
      ? check.allow(sessionId, agentPath, roomId)
      : check.wouldAllow(sessionId, agentPath, roomId);
  } catch {
    return false;
  }
}
