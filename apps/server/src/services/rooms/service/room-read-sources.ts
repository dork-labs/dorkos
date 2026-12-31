/**
 * Where the posts a room read returned came from (spec `fewer-asks` §8.2.1, option 2): a room read
 * is not untrusted in its own right, it passes on the sources of what it returned.
 *
 * - A room anyone outside the team is in (a guest, a bridge, a shared space's channel, an agent
 *   the owner did not make), or an archived one, whose membership when it was archived nobody
 *   kept, is judged as before: a read that returned any outside words passes on the room's
 *   stranger source, `room`.
 * - A team-only room (`roomTeamOf`, read now) judges each post by who wrote it, member now or
 *   not: a post by anyone but the owner or an agent the owner made (one who has left, an author
 *   nobody can place) passes on `room`. The team's own words pass on nothing. A post by one of our
 *   agents written from a chat that had read outside words passes on that chat's sources as they
 *   stood when it was written, kept on its row (`writer_sources`, `chain-origin.ts`) so a restart
 *   keeps them; one whose sources were not kept (a stand-in, a row from before the column, one
 *   that does not read back) passes on an unknown source. Any other post that holds outside words
 *   (a mini app's reply or forwarded comment, a post held for who was calling) passes on `room`.
 *
 * Anything that cannot be read fails closed: the room's stranger source.
 *
 * @module services/rooms/service/room-read-sources
 */
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import { env } from '../../../env.js';
import { readOwnerAccount } from '../../core/auth/index.js';
import { authorOrigin, type AuthorRegistry } from '../author-registry.js';
import type { PassedOn } from '../../core/capabilities/mark-caller-turn.js';
import {
  entrySourcesOf,
  savedEntrySourcesOf,
  storedEntrySourcesOf,
} from '../limits/chain-origin.js';
import {
  answersOutsideWords,
  postCarriesWriterWords,
  strangerMarkForEntries,
} from '../limits/turn-ceiling.js';
import type { RoomService } from '../room-service.js';

/** One message a read returned, with the room it is in. */
export interface ReadMessage {
  roomId: string;
  entry: RoomEntry;
}

/** A room's stranger source: never one connected account's, so it always asks. */
const ROOM: ReadMarkSource = Object.freeze({ kind: 'room', tool: 'rooms' });

/** The source of words a post carried whose sources nobody kept. */
const UNKNOWN: ReadMarkSource = Object.freeze({ kind: 'unknown', tool: 'rooms' });

/** Who is the team in a team-only room now, or `null`; a check that fails reads as not. */
function teamOf(rooms: RoomService, roomId: string): ((authorId: string) => boolean) | null {
  try {
    return rooms.teamForReads(roomId);
  } catch {
    return null;
  }
}

/** Whether these posts hold outside words, by the rule a room turn answering them is marked by. */
function holdOutsideWords(
  authors: AuthorRegistry,
  roomId: string,
  entries: readonly RoomEntry[],
  owner: (authorId: string) => boolean
): boolean {
  return (
    strangerMarkForEntries(env.DORKOS_MARK_STRANGER_TURNS, authors, entries, owner, roomId)
      .carriedOutsider === true || answersOutsideWords(authors, entries, roomId)
  );
}

/** Whether a post is our own agent's words, carrying only what its writer chats read. */
function agentPostWithWriterWords(authors: AuthorRegistry, roomId: string, entry: RoomEntry) {
  const record = authors.getMany([entry.authorId]).get(entry.authorId);
  return (
    record?.kind === 'agent' &&
    authorOrigin(record.naturalKey) === 'local' &&
    entry.body?.via === undefined &&
    postCarriesWriterWords(entry.id, roomId)
  );
}

/** Whether these posts in this room hold outside words. */
type HoldsOutsideWords = (roomId: string, entries: readonly RoomEntry[]) => boolean;

/**
 * The sources one post in a team-only room passes on. A post is judged by who wrote it, not by who
 * is in the room now: one by anyone but the owner or an agent the owner made, a member now or not,
 * passes on the room's source. The room's own voice is DorkOS's text, judged as before.
 */
function postSources(
  authors: AuthorRegistry,
  roomId: string,
  entry: RoomEntry,
  team: (authorId: string) => boolean,
  holds: HoldsOutsideWords
): readonly ReadMarkSource[] {
  const record = authors.getMany([entry.authorId]).get(entry.authorId);
  if (record?.kind !== 'system' && !team(entry.authorId)) return [ROOM];
  if (agentPostWithWriterWords(authors, roomId, entry)) {
    const sources = entrySourcesOf(entry.id, roomId) ?? [];
    return sources.length > 0 ? sources : [UNKNOWN];
  }
  if (holds(roomId, [entry])) return [ROOM];
  if (record?.kind !== 'agent') return [];
  // A clean post whose row names sources anyway (one an edit widened, or only trusted reads)
  // passes them on, and one whose row names none passes on nothing. A stored value that does not
  // read back was never written by this server: unknown.
  const stored = storedEntrySourcesOf(entry.id, roomId);
  return stored === undefined ? [UNKNOWN] : (stored ?? []);
}

/**
 * What one post passes on, with what its writer chats' saved records named. Where that was kept it
 * speaks for an unknown source, which may only mean the writer's process had restarted.
 */
function withSaved(
  roomId: string,
  entries: readonly RoomEntry[],
  sources: readonly ReadMarkSource[]
): PassedOn {
  const kept = entries.map((entry) => savedEntrySourcesOf(entry.id, roomId));
  const all = kept.every((one) => one !== null);
  return {
    sources: sources.map((source) => ({
      source,
      carried: all && source.kind === 'unknown' ? 'recorded' : true,
    })),
    saved: kept.flatMap((one) => one ?? []),
  };
}

/**
 * Several reads' answers as one: each source once, kept as the reader's own when any says so.
 *
 * @param all - What each part of the read passes on.
 */
export function passedOnTogether(all: readonly PassedOn[]): PassedOn {
  const sources = new Map<string, PassedOn['sources'][number]>();
  for (const passed of all.flatMap((one) => one.sources)) {
    const key = JSON.stringify(passed.source);
    if (sources.get(key)?.carried !== true) sources.set(key, passed);
  }
  return { sources: [...sources.values()], saved: all.flatMap((one) => one.saved) };
}

/**
 * The sources of everything a room read returned, each room judged by who is in it now, and what
 * its writer chats' saved records named.
 *
 * @param rooms - The rooms service, for its author records and who is in each room.
 * @param read - The messages, each with its room.
 */
export function roomReadPassedOn(rooms: RoomService, read: readonly ReadMessage[]): PassedOn {
  try {
    const authors = rooms.authorRegistry;
    const ownerId = readOwnerAccount()?.id ?? null;
    const holds: HoldsOutsideWords = (roomId, entries) =>
      holdOutsideWords(authors, roomId, entries, (id) => authors.isOwner(id, ownerId));
    const byRoom = new Map<string, RoomEntry[]>();
    for (const { roomId, entry } of read)
      byRoom.set(roomId, [...(byRoom.get(roomId) ?? []), entry]);
    const passed = [...byRoom].flatMap(([roomId, entries]) => {
      const team = teamOf(rooms, roomId);
      if (!team) return [withSaved(roomId, entries, holds(roomId, entries) ? [ROOM] : [])];
      return entries.map((entry) =>
        withSaved(roomId, [entry], postSources(authors, roomId, entry, team, holds))
      );
    });
    // One of each: a hundred posts from one chat pass on its sources once.
    return passedOnTogether(passed);
  } catch {
    return { sources: [{ source: ROOM, carried: true }], saved: [] };
  }
}
