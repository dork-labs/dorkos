/**
 * A turn's read of a room's attached file passes on the sources of the post it came with, rather
 * than counting as a room attachment in its own right, when that is provably the posted file (spec
 * `fewer-asks` §8.2.1: "a room attachment carries its room's sources"). The rooms domain answers
 * which post a file is and whether its bytes are still the posted ones
 * (`rooms/attachments/attachment-read-sources.ts`), set at boot; this side only asks.
 *
 * Only a runtime's own file read asks ({@link markRunningTurnRead}): a source carried from
 * another chat, a post or a stored row never does, so a file read once and changed since is never
 * re-judged by its bytes now. Anything the answer cannot settle keeps `room-attachments`, which no
 * trusted entry covers, so it marks as before. Each source passed on is then judged like any
 * other read, the trusted-source check included.
 *
 * @module services/core/turn-power/mark-record/attachment-read-sources
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { markRunningTurnOutsider } from '../turn-levels.js';

/** A runtime's read of one of a room's files, by the real path it named. */
export type AttachmentRead = Extract<ReadMarkSource, { kind: 'file-place' }> & {
  readonly place: 'room-attachments';
  readonly path: string;
};

/**
 * The sources a read of a room's file passes on: those of the post it came with (an empty list
 * for a clean one), or `undefined` when the read cannot be tied to a post whose bytes it still is.
 */
export type RoomAttachmentReadSources = (
  read: AttachmentRead
) => readonly ReadMarkSource[] | undefined;

let port: RoomAttachmentReadSources | undefined;

/**
 * Set how a room's file is tied to its post, once at boot.
 *
 * @param next - The rooms domain's answer, or `undefined` to tie none.
 */
export function setRoomAttachmentReadSources(next: RoomAttachmentReadSources | undefined): void {
  port = next;
}

/** A source passed on, never itself a read of a file that a later ask could tie again. */
function asPassedOn(source: ReadMarkSource): ReadMarkSource {
  if (source.kind !== 'file-place' || source.place !== 'room-attachments') return source;
  const { path: _path, ...rest } = source;
  return rest;
}

/**
 * The sources a runtime's read passes on: itself, or, for a read of a room's file that is
 * provably its post's, that post's sources.
 *
 * @param source - What the read read.
 */
export function readSourcesOf(source: ReadMarkSource): readonly ReadMarkSource[] {
  if (
    source.kind !== 'file-place' ||
    source.place !== 'room-attachments' ||
    typeof source.path !== 'string' ||
    !port
  ) {
    return [source];
  }
  try {
    const passed = port(source as AttachmentRead);
    return passed === undefined ? [source] : passed.map(asPassedOn);
  } catch {
    return [source];
  }
}

/**
 * Mark a chat's running turn for a runtime's own read, as `markRunningTurnOutsider` does, with a
 * read of a room's file standing for its post's sources. A clean post's file marks nothing.
 *
 * @param sessionId - The chat.
 * @param agentPath - The agent the turn acts as, if known.
 * @param source - What the read read.
 * @param options - As `markRunningTurnOutsider`'s.
 */
export function markRunningTurnRead(
  sessionId: string,
  agentPath?: string,
  source?: ReadMarkSource,
  options?: { mayTrust?: boolean }
): void {
  if (source === undefined) {
    markRunningTurnOutsider(sessionId, agentPath, source, options);
    return;
  }
  for (const one of readSourcesOf(source)) {
    markRunningTurnOutsider(sessionId, agentPath, one, options);
  }
}
