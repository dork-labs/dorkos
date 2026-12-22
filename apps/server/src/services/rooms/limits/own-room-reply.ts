/**
 * The same-room reply rule, as the rooms layer asks it (spec `fewer-asks` §8.2.1): a marked
 * turn's post into room R goes without a card only when every source its chat ever took outside
 * words from is R's own words, and every file it attaches is the agent's own. The source rule
 * lives with the marks (`core/turn-power/marks-from.ts`); startup hands it in here, so the rooms
 * layer imports no turn-power code for it.
 *
 * Fails closed: until startup sets it, and whenever it throws, nothing passes and the card stays.
 *
 * @module server/services/rooms/limits/own-room-reply
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { PROJECTED_ATTACHMENTS_ROOT } from '@dorkos/shared/room-attachment-paths';
import { resolveDorkHome } from '../../../lib/dork-home.js';

/** The rule, as startup hands it in. */
export interface OwnRoomReplyCheck {
  /**
   * Whether the post may go without a card. When it may, the `own-room-reply` row is written once
   * the post lands; when it may not, any earlier note for the chat is cleared.
   */
  allow(sessionId: string, agentPath: string | undefined, roomId: string): boolean;
  /** The same answer, read only: for a decision made before anything posts. */
  wouldAllow(sessionId: string, agentPath: string | undefined, roomId: string): boolean;
  /** Forget a reply let through whose post did not land, so no row says it posted. */
  forget(sessionId: string): void;
  /** Whether a post is a reply the rule let through from this seat chat into this room. */
  isOwnPost(entryId: string, roomId: string, sessionId: string): boolean;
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
 * @param posting - `false` to decide without noting anything, before a post is due.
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

/**
 * Forget a reply the rule let through whose post did not land.
 *
 * @param sessionId - The chat.
 */
export function forgetOwnRoomReply(sessionId: string): void {
  try {
    check?.forget(sessionId);
  } catch {
    // Nothing was noted, or nothing can be: no row is written either way.
  }
}

/**
 * Whether a post the seat chat is shown is its own same-room reply: one the rule let through from
 * that very chat into this room, so its mark came from this room's words alone. `false` until
 * startup sets the rule, and whenever it throws.
 *
 * @param entryId - The post.
 * @param roomId - The room the turn runs in.
 * @param sessionId - The seat chat taking the turn.
 */
export function isOwnRoomReplyPost(entryId: string, roomId: string, sessionId: string): boolean {
  try {
    return check?.isOwnPost(entryId, roomId, sessionId) ?? false;
  } catch {
    return false;
  }
}

/** Whether `inner` is `outer` or inside it, on real paths. */
function isWithin(outer: string, inner: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A path's real form, or `undefined` when it cannot be resolved. */
function real(target: string): string | undefined {
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

/**
 * Whether every file a post attaches is the agent's own: really inside its working folder, and
 * neither among the room attachments projected there (`PROJECTED_ATTACHMENTS_ROOT`, every room's
 * files in one folder) nor under the rooms directory. A file from anywhere else is a second source
 * for the same-room reply rule (Security's Must on #6024), so the post keeps its card. `true` for a
 * post that attaches nothing; `false` for one that attaches with no folder to judge against, or a
 * path that does not resolve.
 *
 * @param attachments - What the post names, as the call passed it.
 * @param cwd - The calling session's folder.
 */
export function attachesOnlyOwnFiles(attachments: unknown, cwd: string | undefined): boolean {
  if (attachments === undefined) return true;
  if (!Array.isArray(attachments)) return false;
  if (attachments.length === 0) return true;
  const home = cwd === undefined ? undefined : real(cwd);
  if (home === undefined) return false;
  const projected = path.join(home, PROJECTED_ATTACHMENTS_ROOT);
  const rooms = real(path.join(resolveDorkHome(), 'rooms'));
  return attachments.every((named) => {
    if (typeof named !== 'string') return false;
    const file = real(path.resolve(home, named));
    if (file === undefined || !isWithin(home, file)) return false;
    if (isWithin(real(projected) ?? projected, file)) return false;
    return rooms === undefined || !isWithin(rooms, file);
  });
}
