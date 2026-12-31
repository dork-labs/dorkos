/**
 * Who started the chain a room turn belongs to (DOR-5645, Security's ruling B2), worked out from
 * every message the turn answers or was shown, and the record a room post keeps of the chats that
 * wrote it. Only the Linear allowance reads the result (`liveChainOriginOf` in
 * `core/turn-power/turn-start-marks.ts`); no hold, ceiling or mark reads it. What a restart keeps
 * is worked out beside it, in `post-origins.ts`.
 *
 * A room turn is `team` only when every message it was shown came from the owner or from our own
 * agents on a `team` chain. One message from anybody else makes it `stranger`; one nobody can place
 * (an author with no record, a post nobody noted, a restart) makes it `unknown`. Both ask.
 *
 * A post's origin is kept here in memory and bounded, oldest first, like the chats' own. Its
 * sources live on its row (`writer_sources`), read through {@link setPostSourcesStore}.
 *
 * @module server/services/rooms/limits/chain-origin
 */
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { RoomMember } from '@dorkos/shared/room-schemas';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import { parseWriterSources } from '../../../lib/mark-sources/stored-mark-sources.js';
import { authorOrigin, type AuthorRegistry } from '../author-registry.js';
import { entriesHoldOutsideWords, type ReadEntry } from './turn-ceiling.js';

export type { ChainOrigin };

/** A message a turn answers or was shown; a reaction shown on the agent's own post has no id. */
type OriginEntry = ReadEntry;

/** What a kept record nobody can read counts as. */
const UNKNOWN: ReadMarkSource = Object.freeze({ kind: 'unknown' });

/** How many posts are remembered. */
const MEMORY = 10_000;

/** Each room post's chain origin, from the chat that wrote it. */
const posts = new Map<string, ChainOrigin>();

/**
 * Each room post's sources, for a process with no database wired (tests): where the words of the
 * verified chats that wrote it came from, so a read of the post can pass them on (spec `fewer-asks`
 * §8.2.1). With a {@link PostSourcesStore} the row's `writer_sources` is the only answer, so an edit
 * that rewrote the column is never hidden behind what was kept here.
 */
const postSources = new Map<string, readonly ReadMarkSource[]>();

/** Where a room post's stored writer sources are read from. */
export interface PostSourcesStore {
  /** The post's `writer_sources`, or `null` when it has none or there is no such post. */
  read(roomId: string, entryId: string): string | null;
  /** The post's `writer_ever_outside`, or `null` when none was kept or there is no such post. */
  readSaved(roomId: string, entryId: string): string | null;
}

let postSourcesStore: PostSourcesStore | null = null;

/**
 * Read a post's writer sources from its row (`post-sources-store.ts`), set once at boot.
 *
 * @param next - The store, or `null` to read only what this process kept.
 */
export function setPostSourcesStore(next: PostSourcesStore | null): void {
  postSourcesStore = next;
}

/**
 * Keep a room post's chain origin: the strictest of the verified chats that wrote it, the calling
 * chat first. With no calling chat, or for a stand-in DorkOS posted from a hand-off's draft
 * (another chat's words, which Security reads as `unknown`), nothing is kept and the post reads as
 * `unknown`. With `sources`, the post's sources (as its row stores them) are kept the same way.
 *
 * @param entryId - The post's id.
 * @param writers - The verified chats that wrote it, the calling chat first.
 * @param standIn - Whether DorkOS posted it as a hand-off's stand-in.
 * @param originOf - The chats' own record (`liveChainOriginOf`).
 * @param sources - Where the writer chats' words came from, or `undefined` when nobody knows.
 */
export function carryWriterChats(
  entryId: string,
  writers: readonly (string | null | undefined)[] | undefined,
  standIn: boolean,
  originOf: (sessionId: string) => ChainOrigin,
  sources?: readonly ReadMarkSource[]
): void {
  const caller = writers?.[0];
  if (!writers || standIn || typeof caller !== 'string' || caller === '') return;
  const chats = writers.filter((id): id is string => typeof id === 'string' && id !== '');
  posts.delete(entryId);
  posts.set(entryId, strictestOrigin(chats.map(originOf)));
  while (posts.size > MEMORY) posts.delete(posts.keys().next().value!);
  if (!sources) return;
  postSources.delete(entryId);
  postSources.set(entryId, sources);
  while (postSources.size > MEMORY) postSources.delete(postSources.keys().next().value!);
}

/**
 * Where a room post's words came from, as its writer chats held them when it was written (and as
 * any edit since widened them), or `undefined` when nobody knows: a post with no calling chat, a
 * hand-off's stand-in, a row from before the column, a stored value that does not read back, or,
 * with no store, one this process did not keep. A reader counts that as an unknown source.
 *
 * @param entryId - The post's id.
 * @param roomId - The post's room.
 */
export function entrySourcesOf(
  entryId: string,
  roomId: string
): readonly ReadMarkSource[] | undefined {
  return storedEntrySourcesOf(entryId, roomId) ?? undefined;
}

/**
 * As {@link entrySourcesOf}, telling apart a post that stores no sources (`null`: no calling
 * chat, a stand-in, a row from before the column) from one whose stored value does not read back,
 * or could not be read at all (`undefined`), which only something other than this server wrote.
 *
 * @param entryId - The post's id.
 * @param roomId - The post's room.
 */
export function storedEntrySourcesOf(
  entryId: string,
  roomId: string
): readonly ReadMarkSource[] | null | undefined {
  if (!postSourcesStore) return postSources.get(entryId) ?? null;
  try {
    const stored = postSourcesStore.read(roomId, entryId);
    return stored === null ? null : parseWriterSources(stored);
  } catch {
    return undefined;
  }
}

/**
 * What the saved records of a post's writer chats named when it was written, for a reader's own
 * record: `null` when none was kept, an unknown source when what was kept can't be read.
 *
 * @param entryId - The post's id.
 * @param roomId - The post's room.
 */
export function savedEntrySourcesOf(
  entryId: string,
  roomId: string
): readonly ReadMarkSource[] | null {
  if (!postSourcesStore) return null;
  try {
    const stored = postSourcesStore.readSaved(roomId, entryId);
    return stored === null ? null : (parseWriterSources(stored) ?? [UNKNOWN]);
  } catch {
    return [UNKNOWN];
  }
}

/**
 * A room post's chain origin, or `unknown` when none was kept.
 *
 * @param entryId - The post's id.
 * @internal Exported for testing.
 */
export function entryChainOriginOf(entryId: string): ChainOrigin {
  return posts.get(entryId) ?? 'unknown';
}

/**
 * Forget every post's origin, as a restart does. For tests.
 *
 * @internal Exported for testing.
 */
export function resetPostChainOrigins(): void {
  posts.clear();
  postSources.clear();
}

/**
 * One message's origin, by its author and its own record.
 *
 * @param authors - The registry holding the stored author records.
 * @param entry - The message.
 * @param owner - The room subsystem's authoritative owner predicate.
 * @param roomId - The room, to read a post's kept marks.
 */
function originOfEntry(
  authors: AuthorRegistry,
  entry: OriginEntry,
  owner: (authorId: string) => boolean,
  roomId: string | undefined
): ChainOrigin {
  // Words a mini app's page wrote, forwarded under whoever's name.
  if (entry.body?.via !== undefined) return 'stranger';
  const record = authors.getMany([entry.authorId]).get(entry.authorId);
  if (record === undefined) return 'unknown';
  if (authorOrigin(record.naturalKey) !== 'local') return 'stranger';
  if (record.kind === 'human') {
    // A mini app's reply (written under the person's own id, kept with the outsider mark) or a post
    // held for who was calling (a network sign-in) holds outside words by its own record.
    if (entriesHoldOutsideWords([entry], roomId)) return 'stranger';
    return owner(entry.authorId) ? 'team' : 'stranger';
  }
  // The room's own voice quotes text others wrote (a connected app's event, a canvas title).
  if (record.kind === 'system') return 'unknown';
  // An agent: its post says which chain wrote it. A reaction (no id) is our own agent's emoji and
  // name, nothing else, so it counts as ours whichever chain it reacted from: an accepted gap.
  return entry.id === undefined ? 'team' : entryChainOriginOf(entry.id);
}

/** What {@link roomOpenToOutsiders} reads: who is in the room, and whether it reaches outside. */
export interface RoomReachDeps {
  store: {
    listMembers?(roomId: string): readonly Pick<RoomMember, 'authorId'>[];
    listFormerAuthorIds?(roomId: string): string[];
    isRemoteTimelineRoom?(roomId: string): boolean;
  };
  authors: AuthorRegistry;
  bridgedFraming?(roomId: string): unknown;
}

/**
 * Whether anyone outside the team can read the room, by who is in it and where it reaches: a
 * bridge to a chat app, a copy of a space's channel, or anyone who is not the owner or one of our
 * agents among its members (one who has not spoken yet counts too) or among those who once wrote
 * here and have left. Unlike the re-seat's reader
 * (`room-outsiders.ts`), a post kept with the outsider mark does not count: that mark says an agent
 * read outside text, which is exactly what must not decide who started a chain. Anything it cannot
 * read counts as open.
 *
 * @param deps - See {@link RoomReachDeps}.
 * @param roomId - The room.
 * @param owner - The room subsystem's authoritative owner predicate.
 */
export function roomOpenToOutsiders(
  deps: RoomReachDeps,
  roomId: string,
  owner: (authorId: string) => boolean
): boolean {
  const { store, bridgedFraming } = deps;
  if (!store.listMembers || !store.listFormerAuthorIds || !store.isRemoteTimelineRoom) return true;
  if (!bridgedFraming) return true;
  try {
    if (bridgedFraming(roomId) !== null || store.isRemoteTimelineRoom(roomId)) return true;
    // Who is in it, and who once wrote here and has left: a removed person's topic or canvas title
    // can still be in front of the turn after their posts scroll away.
    const ids = [
      ...store.listMembers(roomId).map((member) => member.authorId),
      ...store.listFormerAuthorIds(roomId),
    ];
    const records = deps.authors.getMany(ids);
    return ids.some((authorId) => {
      const record = records.get(authorId);
      if (record === undefined || authorOrigin(record.naturalKey) !== 'local') return true;
      return record.kind === 'human' && !owner(authorId);
    });
  } catch {
    return true;
  }
}

/**
 * Who started the chain of a room turn that answers or was shown these messages. `unknown` for
 * none at all. A room anyone outside can read ({@link roomOpenToOutsiders}) is never `team`: its
 * topic, canvas titles and member names reach the turn too, and no record says who wrote them.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers or was shown, and who reacted to its own posts.
 * @param owner - The room subsystem's authoritative owner predicate.
 * @param roomHasOutsiders - Whether anyone outside the team can read the room.
 * @param roomId - The room, to read a post's kept marks.
 */
export function chainOriginForEntries(
  authors: AuthorRegistry,
  entries: readonly OriginEntry[],
  owner: (authorId: string) => boolean,
  roomHasOutsiders: boolean,
  roomId?: string
): ChainOrigin {
  const origin = strictestOrigin(
    entries.map((entry) => originOfEntry(authors, entry, owner, roomId))
  );
  return origin === 'team' && roomHasOutsiders ? 'unknown' : origin;
}
