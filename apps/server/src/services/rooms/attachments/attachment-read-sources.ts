/**
 * Which post a room file an agent read came with, and the sources that read passes on (spec
 * `fewer-asks` §8.2.1): the rooms domain's half of `roomFileReadSources`
 * (`core/turn-power/mark-record/own-room-words.ts`).
 *
 * A read is tied to a post only when every step holds:
 *
 * 1. Its real path, symlinks resolved, is a projected copy: `<entry id>/<attachment id>-<name>`
 *    directly under a {@link PROJECTED_ATTACHMENTS_ROOT}, named exactly as the projector names it.
 * 2. Exactly one attachment record is bound to that entry under that id, and it kept a content
 *    hash when it was stored. A mirrored file or a record from before the hash kept none.
 * 3. The file's bytes now hash to that, so an overwritten copy (a projection is a hardlink, so a
 *    write to it is a write to the room's own file) is never read as the post's.
 * 4. The post is still there.
 *
 * The answer comes with a check for after the read (`unchanged`): the path still leads to the
 * same file, with the same inode, size and change time as when it was hashed. A runtime that
 * cannot ask it after the read does not tie the read at all.
 *
 * Then the read passes on what a room read of that one post would (`roomReadSources`): nothing for
 * the team's own clean words, its writer chats' sources, or the room's stranger source. Anything
 * else answers `undefined`, which keeps the read a room attachment's: it marks, and no trusted
 * entry covers it.
 *
 * @module server/services/rooms/attachments/attachment-read-sources
 */
import fs from 'fs';
import path from 'path';
import type { Db } from '@dorkos/db';
import { PROJECTED_ATTACHMENTS_ROOT } from '@dorkos/shared/room-attachment-paths';
import type { RoomAttachmentReadSources } from '../../core/turn-power/mark-record/own-room-words.js';
import type { RoomService } from '../room-service.js';
import type { RoomStore } from '../room-store.js';
import { roomReadSources } from '../service/room-read-sources.js';
import { projectedAttachmentPath } from './attachment-paths.js';
import {
  AttachmentRowStore,
  attachmentContentHash,
  type AttachmentRow,
} from './attachment-row-store.js';

/** A ULID, as entry and attachment ids are. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The projected root, in this platform's separators. */
const PROJECTED_ROOT = path.join(...PROJECTED_ATTACHMENTS_ROOT.split('/'));

/** The entry and attachment a projected copy's real path names, or `undefined`. */
function projectedIds(real: string): { entryId: string; attachmentId: string } | undefined {
  const dir = path.dirname(real);
  const root = path.dirname(dir);
  if (root !== PROJECTED_ROOT && !root.endsWith(`${path.sep}${PROJECTED_ROOT}`)) return undefined;
  const entryId = path.basename(dir);
  const attachmentId = path.basename(real).slice(0, 26);
  if (!ULID.test(entryId) || !ULID.test(attachmentId)) return undefined;
  return { entryId, attachmentId };
}

/** What a file is now: its device, inode, size and change time. Any write moves the change time. */
function fingerprintOf(real: string): string {
  const stat = fs.statSync(real, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}`;
}

/**
 * The file's fingerprint while it is exactly the bytes the record kept the hash of, taken before
 * and after hashing so a write during the hash is caught; `null` otherwise.
 */
function postedFingerprint(real: string, row: AttachmentRow): string | null {
  if (!row.contentSha256) return null;
  if (
    path.basename(real) !==
    path.posix.basename(projectedAttachmentPath(row.entryId!, row.id, row.name))
  ) {
    return null;
  }
  const stat = fs.statSync(real);
  if (!stat.isFile() || stat.size !== row.size) return null;
  const before = fingerprintOf(real);
  if (attachmentContentHash(fs.readFileSync(real)) !== row.contentSha256) return null;
  return fingerprintOf(real) === before ? before : null;
}

/**
 * The rooms domain's answer for a read of a room's file, over one database.
 *
 * @param db - The database the room store writes.
 * @param store - The room store, for the post.
 * @param rooms - The rooms service, for how a read of the post is judged.
 */
export function attachmentReadSourcesFor(
  db: Db,
  store: RoomStore,
  rooms: RoomService
): RoomAttachmentReadSources {
  const rows = new AttachmentRowStore(db);
  return (read) => {
    try {
      const real = fs.realpathSync(read.path);
      const ids = projectedIds(real);
      if (!ids) return undefined;
      const bound = rows.boundTo(ids.entryId, ids.attachmentId);
      const posted = bound.length === 1 ? postedFingerprint(real, bound[0]!) : null;
      if (posted === null) return undefined;
      const roomId = bound[0]!.roomId;
      const entry = store.getEntryById(roomId, ids.entryId);
      if (!entry) return undefined;
      return {
        sources: roomReadSources(rooms, [{ roomId, entry }]),
        // Asked once the read is done: the path still leads to the file that was hashed, unchanged.
        unchanged: () => {
          try {
            return fs.realpathSync(read.path) === real && fingerprintOf(real) === posted;
          } catch {
            return false;
          }
        },
      };
    } catch {
      return undefined;
    }
  };
}
