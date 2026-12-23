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
  /** Whether the post may go without a card. Read only: it records nothing. */
  allow(sessionId: string, roomId: string, agentPath: string | undefined): boolean;
  /** Whether a post is a reply the rule let through from this seat chat into this room. */
  isOwnPost(entryId: string, roomId: string, sessionId: string): boolean;
}

/** What the rule let one call through for: the posting chat, its agent, and the room. */
export interface OwnRoomReplyVerdict {
  sessionId: string;
  agentPath: string | undefined;
  roomId: string;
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
 * The verdicts the gate gave, by the call's own parsed input. Keyed by the call, never by the
 * chat, so two posts from one chat at once cannot take each other's, and a call that never posts
 * leaves nothing for a later one: its verdict goes when its input does.
 */
const letThrough = new WeakMap<object, OwnRoomReplyVerdict>();

/** The verdict of the post being written right now, synchronously, or `undefined`. */
let writing: OwnRoomReplyVerdict | undefined;

/**
 * Whether a marked turn's post into this room may go without a card by the same-room reply rule.
 *
 * @param sessionId - The chat whose words the post carries.
 * @param agentPath - The posting agent's home, from its verified identity.
 * @param roomId - The room the post goes to.
 * @param call - The call's parsed input, to keep a yes for that call alone
 *   ({@link armOwnRoomReply}); leave it out to decide without keeping anything.
 */
export function ownRoomReplyAllowed(
  sessionId: string,
  agentPath: string | undefined,
  roomId: string,
  call?: object
): boolean {
  if (check === undefined) return false;
  let allowed: boolean;
  try {
    allowed = check.allow(sessionId, roomId, agentPath);
  } catch {
    allowed = false;
  }
  if (allowed && call !== undefined) letThrough.set(call, { sessionId, agentPath, roomId });
  return allowed;
}

/**
 * Hand the gate's yes for this call to the post the handler writes next, synchronously. Called as
 * the post's arguments are built, right before the write; cleared once the write has taken it, and
 * at the latest when the current task ends, so a write that threw leaves nothing behind.
 *
 * @param call - The call's parsed input, as the gate saw it.
 */
export function armOwnRoomReply(call: object): void {
  const verdict = letThrough.get(call);
  letThrough.delete(call);
  writing = verdict;
  if (verdict !== undefined) {
    queueMicrotask(() => {
      if (writing === verdict) writing = undefined;
    });
  }
}

/**
 * Run a synchronous post with a verdict the stand-in decided itself (`seat-stand-in.ts`).
 *
 * @param verdict - What the rule let the post through for, or `undefined`.
 * @param post - The write.
 */
export function withOwnRoomReply<T>(verdict: OwnRoomReplyVerdict | undefined, post: () => T): T {
  const outer = writing;
  writing = verdict;
  try {
    return post();
  } finally {
    writing = outer;
  }
}

/**
 * A post that just landed, as the record of the same-room reply rule reads it: its room, the chat
 * it names as its own, and the yes the rule gave the call that wrote it, taken once.
 *
 * @param entry - The landed post.
 */
export function landedPostOf(entry: { roomId: string; sessionId?: string | null | undefined }): {
  roomId: string;
  sessionId?: string | null | undefined;
  letThrough?: OwnRoomReplyVerdict;
} {
  const verdict = writing;
  writing = undefined;
  return {
    roomId: entry.roomId,
    sessionId: entry.sessionId,
    ...(verdict !== undefined ? { letThrough: verdict } : {}),
  };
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
