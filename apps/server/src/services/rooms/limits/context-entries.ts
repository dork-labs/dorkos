/**
 * Which room messages a turn's context puts in front of the agent, so the turn can be marked on
 * what it was shown and not only on what it answers (DOR-4453 F1).
 *
 * @module server/services/rooms/limits/context-entries
 */
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { RoomEntry, RoomEntryReaction } from '@dorkos/shared/room-schemas';
import type { AuthorRegistry } from '../author-registry.js';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { OlderSeatReader } from '../../core/turn-power/chain-origin/saved-origins.js';
import { chainOriginForEntries, roomOpenToOutsiders, savedEntrySourcesOf } from './chain-origin.js';
import { isOwnRoomReplyPost } from './own-room-reply.js';
import { olderSeatReaderFrom, savedOriginForEntries, type PostOriginDeps } from './post-origins.js';
import {
  answersOutsideWords,
  answersSomeoneElse,
  entriesHoldOutsideWords,
  isEntryAuthorExternal,
  strangerMarkForEntries,
  type ReadEntry,
} from './turn-ceiling.js';

/**
 * The id of every room message a built context shows the agent besides the one it answers: the
 * unread window, a gathered burst, a thread turn's channel glance, and the thread opener's excerpt.
 *
 * The agent's own recent posts are left out: it wrote them. So is room text that is not a
 * message, which a non-owner may have written. That gap is accepted, pending Security's sign-off,
 * and no check may rely on the mark covering it:
 *
 * - the room's topic, up to 500 characters, rendered on every turn. No editor is recorded for it,
 *   so a turn cannot be marked by who set it;
 * - canvas document titles and links, whose author the canvas names by handle only;
 * - roster names and a forum topic's name.
 *
 * A bridged group's far-end title is not shown at all while it still names the room
 * (`room-context.ts` `roomName`), so it needs no mark.
 *
 * @param context - The context `buildRoomContext` returned for this turn.
 * @internal Exported for testing.
 */
export function contextEntryIds(context: RoomContextData): string[] {
  return [
    ...context.pending.map((entry) => entry.id),
    ...(context.gathered ?? []).map((entry) => entry.id),
    ...(context.channelTail ?? []).map((entry) => entry.id),
    ...(context.thread ? [context.thread.rootEntryId] : []),
  ];
}

/** What {@link marksForShown} reads: the room log, its reactions, its authors and the owner. */
export interface ShownMarkDeps {
  store: { listEntriesByIds(roomId: string, ids: string[]): RoomEntry[] };
  reactions: {
    listFor(roomId: string, entryIds: readonly string[]): Map<string, RoomEntryReaction[]>;
  };
  authors: AuthorRegistry;
  isOwnerAuthor: (authorId: string) => boolean;
}

/**
 * The room subsystem's owner predicate, as this file hands it on to the checks it calls: read in
 * this one place, so the marks and the chain origin judge the owner the same way.
 *
 * @param deps - See {@link ShownMarkDeps}.
 */
function ownerOf(deps: Pick<ShownMarkDeps, 'isOwnerAuthor'>): (authorId: string) => boolean {
  return deps.isOwnerAuthor;
}

/** What {@link chainOriginsForShown} reads besides: who can read the room, and who is the team. */
export type ShownOriginDeps = ShownMarkDeps & Omit<PostOriginDeps, 'owner'>;

/** The same readers, as the posts' saved origins are judged with ({@link ownerOf}). */
function postOriginDeps(deps: ShownOriginDeps): PostOriginDeps {
  return { ...deps, owner: ownerOf(deps) };
}

/**
 * Everyone whose reaction stands on the agent's own recent posts, the posts whose reactions the
 * context shows as acknowledgments, leaving out the agent itself (DOR-4144). The context renders
 * at most five of them by name, beside the emoji; reading every one can only add a mark. Who
 * reacted is someone the turn was shown, as a line's author is.
 *
 * @param deps - The room's reactions.
 * @param roomId - The room.
 * @param context - The context built for this turn.
 * @param selfAuthorId - The author id of the agent taking the turn.
 */
function shownReactors(
  deps: Pick<ShownMarkDeps, 'reactions'>,
  roomId: string,
  context: RoomContextData,
  selfAuthorId: string
): ReadEntry[] {
  if (context.ownRecent.length === 0) return [];
  const pills = deps.reactions.listFor(
    roomId,
    context.ownRecent.map((entry) => entry.id)
  );
  const reactors = new Set<string>();
  for (const row of pills.values())
    for (const pill of row) for (const authorId of pill.authorIds) reactors.add(authorId);
  reactors.delete(selfAuthorId);
  return [...reactors].map((authorId) => ({ authorId }));
}

/** A message a room turn answers, with what says where its words came from. */
type AnsweredEntry = Pick<RoomEntry, 'id' | 'authorId'> & Pick<ReadEntry, 'body'>;

/**
 * What a room turn carries for every message it answers AND every message its context showed,
 * read from the room log once:
 *
 * - the outsider mark (`carriedOutsider`): a non-owner's unaddressed post in the window marks the
 *   turn as surely as one that named the agent (DOR-3858, behind its boot flag), and so does a
 *   mini app's post or forward, whatever the flag (DOR-4587, `strangerMarkForEntries`);
 * - the outside-words note (`outsideWords`): a turn shown outside words is marked the same as one
 *   that answered them, so a later raise asks (DOR-4144). A stamp, never a ceiling: it lowers
 *   nothing (Security M4).
 *
 * Both read the messages {@link contextEntryIds} names, so neither counts the agent's own recent
 * posts, and both read who reacted to those posts ({@link shownReactors}): a stranger's reaction
 * shown as an acknowledgment counts as a stranger's line does (DOR-4144).
 *
 * The note also leaves out any shown message the turn's own agent wrote, which today can only be
 * the opener of a thread it started: a noted chat's posts are kept with the outsider mark, so
 * counting its own post would keep the chat noted by what it wrote itself, turn after turn, for as
 * long as the thread is in use. The mark still counts that opener (DOR-4453).
 *
 * @param enabled - Whether `DORKOS_MARK_STRANGER_TURNS` is on.
 * @param deps - See {@link ShownMarkDeps}.
 * @param roomId - The room the turn runs in.
 * @param answered - The messages the turn answers; empty for an aside, which answers nothing.
 * @param context - The context built for this turn.
 * @param selfAuthorId - The author id of the agent taking the turn.
 */
export function marksForShown(
  enabled: boolean,
  deps: ShownMarkDeps,
  roomId: string,
  answered: readonly AnsweredEntry[],
  context: RoomContextData,
  selfAuthorId: string
): { carriedOutsider?: true; outsideWords?: true } {
  const shown = deps.store.listEntriesByIds(roomId, contextEntryIds(context));
  const others = shown.filter((entry) => entry.authorId !== selfAuthorId);
  const reactors = shownReactors(deps, roomId, context, selfAuthorId);
  return {
    ...strangerMarkForEntries(
      enabled,
      deps.authors,
      [...answered, ...shown, ...reactors],
      ownerOf(deps),
      roomId
    ),
    ...(answersOutsideWords(deps.authors, [...answered, ...others], roomId) ||
    reactors.some((reactor) => isEntryAuthorExternal(deps.authors, reactor.authorId))
      ? { outsideWords: true as const }
      : {}),
  };
}

/**
 * Whose words a room turn answers, as the spread a `RoomTurnRequest` takes: `outside` when someone
 * who is neither the owner nor one of our agents wrote any of them (`answersSomeoneElse`).
 *
 * @param deps - The room's authors and the owner predicate.
 * @param roomId - The room the turn runs in.
 * @param answered - Every message the turn answers.
 * @param inSpaceRoom - Whether the turn is in a local copy of a space's channel.
 */
export function wordsFromFor(
  deps: Pick<ShownMarkDeps, 'authors' | 'isOwnerAuthor'>,
  roomId: string,
  answered: readonly AnsweredEntry[],
  inSpaceRoom: boolean
): { wordsFrom?: 'outside' } {
  return answersSomeoneElse(deps.authors, answered, ownerOf(deps), inSpaceRoom, roomId)
    ? { wordsFrom: 'outside' }
    : {};
}

/**
 * Whether every outside word a room turn answers or was shown is this room's own: no message, its
 * agent's own recent posts included, carries a mark from anywhere else (a post whose writer had
 * read outside text, a mini app's post or forward, a post held to the default). What a stranger
 * posted here is this room's words; what a post brought in from elsewhere is not (spec
 * `fewer-asks` §8.2.1, the same-room reply rule).
 *
 * One exception: a reply the rule let through from this very seat chat into this room, on record
 * when it posted (`own-room-reply.ts`). The rule judged that chat's every source to be this room's
 * then, so its mark is not a second source here. Any other post still counts: the agent's post
 * from another chat (even one the room names as the seat's), a carded one, or one not on record.
 *
 * @param deps - See {@link ShownMarkDeps}.
 * @param roomId - The room the turn runs in.
 * @param answered - The messages the turn answers.
 * @param context - The context built for this turn.
 * @param self - The agent taking the turn, by its author id here, and its seat chat when known.
 */
export function shownWordsAllFromRoom(
  deps: Pick<ShownMarkDeps, 'store'>,
  roomId: string,
  answered: readonly AnsweredEntry[],
  context: RoomContextData,
  self: { authorId: string; sessionId?: string | undefined }
): boolean {
  const shown = deps.store
    .listEntriesByIds(roomId, [
      ...contextEntryIds(context),
      ...context.ownRecent.map((entry) => entry.id),
    ])
    .filter(
      (entry) =>
        self.sessionId === undefined ||
        entry.authorId !== self.authorId ||
        entry.sessionId !== self.sessionId ||
        !isOwnRoomReplyPost(entry.id, roomId, self.sessionId)
    );
  return !entriesHoldOutsideWords([...answered, ...shown], roomId);
}

/**
 * What was kept with every message a room turn answers or was shown, its agent's own recent posts
 * included, of its writer chats' saved records: what the seat's own record takes. It marks nothing.
 *
 * @param roomId - The room the turn runs in.
 * @param answered - The messages the turn answers.
 * @param context - The context built for this turn.
 */
export function savedSourcesShown(
  roomId: string,
  answered: readonly Pick<RoomEntry, 'id'>[],
  context: RoomContextData
): readonly ReadMarkSource[] {
  const ids = new Set([
    ...answered.map((entry) => entry.id),
    ...contextEntryIds(context),
    ...context.ownRecent.map((entry) => entry.id),
  ]);
  return [...ids].flatMap((id) => savedEntrySourcesOf(id, roomId) ?? []);
}

/**
 * Who started the chain of a room turn (DOR-5645), over every message it answers AND every message
 * its context showed, and who reacted to its own posts. Unlike {@link marksForShown}, the agent's
 * own recent posts count too: one it wrote on a stranger's chain is still in front of it, and the
 * window is bounded, so a verdict cannot renew itself the way a mark would. It marks and bounds
 * nothing.
 *
 * Two answers over the same messages: `chainOrigin` from what this process kept (`chain-origin.ts`),
 * which the Linear allowance reads, and `savedOrigin` from the posts' own rows
 * (`post-origins.ts`), which the chat's saved record takes.
 *
 * @param deps - See {@link ShownOriginDeps}.
 * @param roomId - The room the turn runs in.
 * @param answered - The messages the turn answers.
 * @param context - The context built for this turn.
 * @param selfAuthorId - The author id of the agent taking the turn.
 */
export function chainOriginsForShown(
  deps: ShownOriginDeps,
  roomId: string,
  answered: readonly AnsweredEntry[],
  context: RoomContextData,
  selfAuthorId: string
): { chainOrigin: ChainOrigin; savedOrigin: ChainOrigin } {
  const shown = shownWithOwn(deps, roomId, context, selfAuthorId);
  return {
    chainOrigin: chainOriginForEntries(
      deps.authors,
      [...answered, ...shown],
      ownerOf(deps),
      roomOpenToOutsiders(deps, roomId, ownerOf(deps)),
      roomId
    ),
    savedOrigin: savedOriginForEntries(postOriginDeps(deps), roomId, {
      starting: answered,
      shown,
    }),
  };
}

/**
 * The saved half of {@link chainOriginsForShown} for an aside, which answers no message: what its
 * context showed, joined with what the chat it came from carried.
 *
 * @param deps - See {@link ShownOriginDeps}.
 * @param roomId - The room the turn runs in.
 * @param carried - The origin the aside carries; absent reads as `unknown`.
 * @param context - The context built for this turn.
 * @param selfAuthorId - The author id of the agent taking the turn.
 */
export function savedOriginForAside(
  deps: ShownOriginDeps,
  roomId: string,
  carried: ChainOrigin | undefined,
  context: RoomContextData,
  selfAuthorId: string
): ChainOrigin {
  return savedOriginOfShown(
    deps,
    roomId,
    carried ?? 'unknown',
    shownWithOwn(deps, roomId, context, selfAuthorId)
  );
}

/**
 * What a turn that answers no message takes from the messages it reads and what it carries.
 *
 * @param deps - See {@link ShownOriginDeps}.
 * @param roomId - The room the turn runs in.
 * @param carried - The origin the turn carries.
 * @param shown - The messages it reads.
 */
export function savedOriginOfShown(
  deps: ShownOriginDeps,
  roomId: string,
  carried: ChainOrigin,
  shown: readonly ReadEntry[]
): ChainOrigin {
  return savedOriginForEntries(postOriginDeps(deps), roomId, { shown, carried: [carried] });
}

/**
 * How a seat older than its chat's origin record is settled, read through this room service
 * (`olderSeatReaderFrom`).
 *
 * @param deps - See {@link ShownOriginDeps}.
 */
export function olderSeatReaderOver(deps: ShownOriginDeps): OlderSeatReader {
  return olderSeatReaderFrom(postOriginDeps(deps));
}

/** Every message a context showed, the agent's own recent posts and who reacted to them included. */
function shownWithOwn(
  deps: ShownMarkDeps,
  roomId: string,
  context: RoomContextData,
  selfAuthorId: string
): ReadEntry[] {
  return [
    ...deps.store.listEntriesByIds(roomId, [
      ...contextEntryIds(context),
      ...context.ownRecent.map((entry) => entry.id),
    ]),
    ...shownReactors(deps, roomId, context, selfAuthorId),
  ];
}
