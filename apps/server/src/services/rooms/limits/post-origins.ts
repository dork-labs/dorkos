/**
 * Who started the chain of each room post, as its row says (`room_entries.chain_origin`), and what
 * a room turn takes from the posts it was given: the saved half of `chain-origin.ts`, which a
 * restart keeps.
 *
 * - {@link postOriginOf} is what the writer saves with a post, from the server's own records and
 *   never from anything a caller says.
 * - {@link savedOriginForEntries} is what a turn takes: the strictest of everything it answers, was
 *   shown and carried.
 *
 * Posts from before the column say `older`. They count as the team's only as history: never when
 * they start the turn, and only in a room whose records show nobody but the team
 * ({@link roomRecordsShowOnlyTeam}). A post written since needs its own saved `team`.
 *
 * Anything unreadable is `unknown`.
 *
 * @module server/services/rooms/limits/post-origins
 */
import { strictestOrigin, type ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { logger } from '../../../lib/logger.js';
import type { OlderSeatReader } from '../../core/turn-power/chain-origin/saved-origins.js';
import { authorOrigin, type AuthorRecord } from '../author-registry.js';
import { roomOpenToOutsiders, type RoomReachDeps } from './chain-origin.js';
import { entriesHoldOutsideWords, type ReadEntry } from './turn-ceiling.js';

/** A post's saved origin; `older` for a post from before the column. */
type StoredPostOrigin = ChainOrigin | 'older';

/** Where the saved origins, and what the older posts' rows show, are read from. */
export interface PostOriginStore {
  /** Each post's saved origin; a post with none, or no such post, is left out. */
  originsOf(roomId: string, entryIds: readonly string[]): ReadonlyMap<string, StoredPostOrigin>;
  /** Whether any post in the room is, by its row, a stranger's or a mini app's, or was held. */
  holdsOutsidePost(roomId: string): boolean;
  /** Everyone whose reaction stands on a post in the room. */
  reactorsIn(roomId: string): readonly string[];
  /** The agent behind each chat message ever sent to a chat; `null` when nobody named one. */
  sendersTo(sessionId: string): readonly (string | null)[];
}

let store: PostOriginStore | null = null;

const NONE_SAVED: ReadonlyMap<string, StoredPostOrigin> = new Map();

/**
 * Read posts' saved origins through this store, set once at boot. Unset, every post is `unknown`.
 *
 * @param next - The store, or `null` to clear it.
 */
export function setPostOriginStore(next: PostOriginStore | null): void {
  store = next;
}

/** Whether an author is an agent the owner made, judged by the agent its row was minted for. */
function isOwnerMade(
  record: Pick<AuthorRecord, 'kind' | 'mintedForManifestId'>,
  isOwnerMadeAgent: ((agentId: string) => boolean) | undefined
): boolean {
  const agentId = record.mintedForManifestId;
  return record.kind === 'agent' && agentId !== null && isOwnerMadeAgent?.(agentId) === true;
}

/** What {@link postOriginOf} works from: all of it from the server's own records. */
export interface PostFacts {
  /** Who wrote it. */
  author: AuthorRecord | null | undefined;
  /** The author is the owner. */
  owner: boolean;
  /** A mini app's page wrote its words, or it was kept with the outsider mark as it came in. */
  fromOutside: boolean;
  /** It was held to the default for who was calling. */
  held: boolean;
  /** DorkOS posted it as a hand-off's stand-in. */
  standIn: boolean;
  /** The verified chats that wrote it, the calling chat first. */
  writers?: readonly (string | null | undefined)[];
}

/**
 * The origin a new post is saved with. An agent's post is as strict as the strictest chat that
 * wrote it, and `team` only from an agent the owner made; with no calling chat, or as a hand-off's
 * stand-in, it is `unknown`. The owner's own is `team` unless its words came from elsewhere. Any
 * other person's is `stranger`. The room's own voice is `unknown`.
 *
 * @param facts - What the server knows of the post.
 * @param originOf - The chats' own record (`chainOriginOf`).
 * @param isOwnerMadeAgent - The owner-made record, by agent id.
 */
export function postOriginOf(
  facts: PostFacts,
  originOf: (sessionId: string) => ChainOrigin,
  isOwnerMadeAgent: (agentId: string) => boolean
): ChainOrigin {
  const { author, writers } = facts;
  if (!author) return 'unknown';
  if (authorOrigin(author.naturalKey) !== 'local') return 'stranger';
  const chats = (writers ?? []).filter((id): id is string => typeof id === 'string' && id !== '');
  if (author.kind === 'human') {
    if (!facts.owner || facts.fromOutside || facts.held) return 'stranger';
    return strictestOrigin(['team', ...chats.map(originOf)]);
  }
  if (facts.fromOutside) return 'stranger';
  if (author.kind !== 'agent' || facts.standIn || facts.held) return 'unknown';
  if (typeof writers?.[0] !== 'string' || writers[0] === '') return 'unknown';
  const origin = strictestOrigin(chats.map(originOf));
  return origin === 'team' && !isOwnerMade(author, isOwnerMadeAgent) ? 'unknown' : origin;
}

/** What the readers here need of a room service: who is in the room, and who is the team. */
export interface PostOriginDeps extends RoomReachDeps {
  /** The room subsystem's authoritative owner predicate. */
  owner: (authorId: string) => boolean;
  isOwnerMadeAgent?(agentId: string): boolean;
}

/**
 * What a room turn takes from the posts it was given, by their saved rows: the strictest of them
 * and of what the turn already carried. Never `team` in a room anyone outside can read.
 *
 * @param deps - See {@link PostOriginDeps}.
 * @param roomId - The room.
 * @param given - `starting`: the posts the turn answers; `shown`: the posts and reactions it is
 *   shown beside them; `carried`: what else it was started with.
 */
export function savedOriginForEntries(
  deps: PostOriginDeps,
  roomId: string,
  given: {
    starting?: readonly ReadEntry[];
    shown?: readonly ReadEntry[];
    carried?: readonly ChainOrigin[];
  }
): ChainOrigin {
  const { starting = [], shown = [], carried = [] } = given;
  try {
    const entries = [...starting, ...shown];
    const ids = entries.flatMap((entry) => entry.id ?? []);
    const saved = store && ids.length > 0 ? store.originsOf(roomId, ids) : NONE_SAVED;
    const records = deps.authors.getMany(entries.map((entry) => entry.authorId));
    const judge = (entry: ReadEntry): StoredPostOrigin =>
      savedOriginOfEntry(deps, roomId, entry, records.get(entry.authorId), saved);
    const startingOrigins = starting.map(judge).map((o) => (o === 'older' ? 'unknown' : o));
    const shownOrigins = shown.map(judge);
    const history = shownOrigins.includes('older')
      ? roomRecordsShowOnlyTeam(deps, roomId)
        ? 'team'
        : 'unknown'
      : 'team';
    const origin = strictestOrigin([
      ...carried,
      ...startingOrigins,
      ...shownOrigins.map((o) => (o === 'older' ? history : o)),
    ]);
    if (origin !== 'team') return origin;
    return roomOpenToOutsiders(deps, roomId, deps.owner) ? 'unknown' : 'team';
  } catch (err) {
    logger.warn('[rooms] could not read who started the posts a turn was given', {
      roomId,
      err: err instanceof Error ? err.message : String(err),
    });
    return strictestOrigin([...carried, 'unknown']);
  }
}

/** One message's origin, by its author and its own row; `older` when its row is from before. */
function savedOriginOfEntry(
  deps: PostOriginDeps,
  roomId: string,
  entry: ReadEntry,
  record: AuthorRecord | undefined,
  saved: ReadonlyMap<string, StoredPostOrigin>
): StoredPostOrigin {
  if (entry.body?.via !== undefined) return 'stranger';
  if (record === undefined) return 'unknown';
  if (authorOrigin(record.naturalKey) !== 'local') return 'stranger';
  if (record.kind === 'human') {
    if (entriesHoldOutsideWords([entry], roomId) || !deps.owner(entry.authorId)) return 'stranger';
    // The owner's own reaction: a name and an emoji.
    if (entry.id === undefined) return 'team';
    return saved.get(entry.id) ?? 'unknown';
  }
  // The room's own voice quotes text others wrote.
  if (record.kind !== 'agent') return 'unknown';
  const origin = entry.id === undefined ? 'team' : (saved.get(entry.id) ?? 'unknown');
  if (origin === 'stranger') return 'stranger';
  return isOwnerMade(record, (id) => deps.isOwnerMadeAgent?.(id) === true) ? origin : 'unknown';
}

/**
 * Whether a room's records show nobody but the team was ever in it: nobody outside can read it
 * ({@link roomOpenToOutsiders}), every agent in it now or that ever wrote or reacted there is one
 * the owner made, and no post is a stranger's or a mini app's, or was held for its caller. Our own
 * agents may have relayed what they read; no record of older posts says so.
 *
 * @param deps - See {@link PostOriginDeps}.
 * @param roomId - The room.
 */
function roomRecordsShowOnlyTeam(deps: PostOriginDeps, roomId: string): boolean {
  if (!store || roomOpenToOutsiders(deps, roomId, deps.owner)) return false;
  const everyone = [
    ...(deps.store.listMembers?.(roomId) ?? []).map((member) => member.authorId),
    ...(deps.store.listFormerAuthorIds?.(roomId) ?? []),
    ...store.reactorsIn(roomId),
  ];
  const records = deps.authors.getMany(everyone);
  return (
    everyone.every((id) => isTeam(deps, id, records.get(id))) && !store.holdsOutsidePost(roomId)
  );
}

function isTeam(deps: PostOriginDeps, authorId: string, record: AuthorRecord | undefined): boolean {
  if (record === undefined || authorOrigin(record.naturalKey) !== 'local') return false;
  if (record.kind === 'human') return deps.owner(authorId);
  if (record.kind === 'system') return true;
  return isOwnerMade(record, (id) => deps.isOwnerMadeAgent?.(id) === true);
}

/**
 * The reader a seat older than its chat's origin record is settled with, once, at its first room
 * turn since (`chain-origin/saved-origins.ts`): the room's records show only the team, and every
 * chat message the seat was sent came from an agent the owner made. Posts written since are not
 * its history; the turn judges those itself.
 *
 * @param deps - See {@link PostOriginDeps}.
 */
export function olderSeatReaderFrom(deps: PostOriginDeps): OlderSeatReader {
  return ({ roomId, sessionId }) =>
    store !== null &&
    roomRecordsShowOnlyTeam(deps, roomId) &&
    store
      .sendersTo(sessionId)
      .every((agentId) => agentId !== null && deps.isOwnerMadeAgent?.(agentId) === true);
}
