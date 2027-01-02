/**
 * What a room turn's triggering messages mean for it. A turn runs at its agent's set level, whoever
 * wrote what it answers (the owner 2026-10-30, DOR-3440). One thing still bounds one: a post held to
 * the runtime's default because of who was calling (a network sign-in, DOR-3037). A teammate in a
 * shared space (DOR-2955) adds a record for the space's monthly limit, which lowers nothing.
 *
 * @module server/services/rooms/limits/turn-ceiling
 */
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { entryHeldToDefault, entryMarksOf } from '../../core/turn-power/turn-levels.js';
import { ceilingCarrying } from '../../core/turn-power/turn-marks.js';
import { roomPostCarriesOutsideWords } from '../../core/turn-power/outside-words.js';
import { authorOrigin, type AuthorRegistry } from '../author-registry.js';
import { isTeammateEntry, isUnknownSpaceAgentPost } from './space-teammates.js';

/**
 * Whether the author of a triggering entry is somebody OUTSIDE this machine: a bridged Telegram or
 * Slack chat. A chat such a message starts seeds no stored mode, so it reads its agent's level.
 *
 * **An unresolvable author is external.** `authorOrigin` answers `'local'` for any key that does not
 * carry the external prefix, and an empty string is such a key, so no record at all is kept apart
 * from a stored key here.
 *
 * @param authors - The registry holding the stored author records.
 * @param authorId - The author of the entry that triggered this turn.
 */
export function isEntryAuthorExternal(authors: AuthorRegistry, authorId: string): boolean {
  const naturalKey = authors.getMany([authorId]).get(authorId)?.naturalKey;
  if (naturalKey === undefined) return true;
  return authorOrigin(naturalKey) !== 'local';
}

/**
 * Whether any entry a turn answers or was shown was written by a person other than the install
 * owner. An extension that posts or relays outside text is not a person and sets no mark.
 *
 * A bridged author is always marked. The room dispatcher has no clean path to
 * the owning connection's approver allowlist, so it cannot prove that a
 * platform identity is the owner's phone. Security chose the conservative
 * result: mark that phone too rather than couple rooms back to relay state.
 * Agents and the room's system voice are not people and remain out of scope.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers or was shown (`context-entries.ts`).
 * @param owner - The room subsystem's authoritative owner predicate. Its registry method delegates
 *   to `isOwnerRecord`; a platform identity's `linkedOwnerKey` does not affect it.
 */
function answersStranger(
  authors: AuthorRegistry,
  entries: readonly Pick<RoomEntry, 'authorId'>[],
  owner: (authorId: string) => boolean
): boolean {
  const records = authors.getMany(entries.map((entry) => entry.authorId));
  return entries.some((entry) => {
    const record = records.get(entry.authorId);
    if (record === undefined) return true;
    if (authorOrigin(record.naturalKey) !== 'local') return true;
    return record.kind === 'human' && !owner(entry.authorId);
  });
}

/** A message a turn answers or was shown, with what says where its words came from. */
export type ReadEntry = Pick<RoomEntry, 'authorId'> & {
  id?: string;
  body?: Pick<RoomEntry['body'], 'via'>;
};

/**
 * Whether any of these messages holds words from outside the team by its own record, whoever its
 * author is: a mini app's post (kept with the outsider mark), a comment a mini app forwarded
 * (`via`), or a post held to the default for who was calling (a network sign-in).
 *
 * Another agent's post written from a chat that had read outside words counts too: the writer
 * keeps it with the outsider mark on its row (DOR-4587), so its kept marks say so here. That mark
 * says outside words came in, not who started the chain: an agent the owner asked to read our own
 * Linear posts marked as well. The Linear allowance reads `chain-origin.ts` for who started it
 * (DOR-5645).
 *
 * @param entries - The messages.
 * @param roomId - The room, to read a post's kept marks.
 */
export function entriesHoldOutsideWords(entries: readonly ReadEntry[], roomId?: string): boolean {
  return entries.some(
    (entry) =>
      entry.body?.via !== undefined ||
      (entry.id !== undefined &&
        (entryMarksOf(entry.id, roomId)?.outsider === true || entryHeldToDefault(entry.id, roomId)))
  );
}

/**
 * The outsider mark a room turn carries for what it answers or was shown (DOR-3858, DOR-4587). A
 * non-owner person's post marks it while the boot flag is on. A post that holds outside words
 * first-hand ({@link entriesHoldOutsideWords}) marks it whatever the flag, so a mini app's reply
 * reaches no send, destructive action or raise unasked.
 *
 * @param enabled - Whether the boot flag is on.
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers or was shown (`context-entries.ts`).
 * @param owner - The room subsystem's authoritative owner predicate.
 * @param roomId - The room, to read a post's kept marks.
 */
export function strangerMarkForEntries(
  enabled: boolean,
  authors: AuthorRegistry,
  entries: readonly ReadEntry[],
  owner: (authorId: string) => boolean,
  roomId?: string
): { carriedOutsider?: true } {
  return (enabled && answersStranger(authors, entries, owner)) ||
    entriesHoldOutsideWords(entries, roomId)
    ? { carriedOutsider: true }
    : {};
}

/**
 * The ceiling a turn this entry starts runs under, as the spread a `RoomTurnRequest` takes. A
 * teammate's only carries their mark (DOR-3036, `ceilingCarrying`). A post held to the default (a
 * person's from the network, DOR-3037) is held to the runtime's default. Every other post has none.
 *
 * @param authors - The registry holding the stored author records.
 * @param entry - The entry that triggered the turn.
 * @param inSpaceRoom - Whether the turn is in a local copy of a space's channel.
 * @param roomId - The local room the turn answers in, which a teammate's mark names.
 */
export function ceilingForEntry(
  authors: AuthorRegistry,
  entry: Pick<RoomEntry, 'id' | 'authorId'> & { roomId?: string },
  inSpaceRoom = false,
  roomId = ''
): { permissionCeiling?: TurnPermissionCeiling } {
  const teammateRecord = (): TurnPermissionCeiling =>
    ceilingCarrying({ teammate: [{ roomId, authorId: entry.authorId }] })!;
  if (isTeammateEntry(authors, entry, inSpaceRoom)) return { permissionCeiling: teammateRecord() };
  if (entryHeldToDefault(entry.id, entry.roomId ?? (roomId || undefined))) {
    return { permissionCeiling: 'runtime-default' };
  }
  if (isUnknownSpaceAgentPost(authors, entry, inSpaceRoom, roomId || undefined)) {
    return { permissionCeiling: teammateRecord() };
  }
  const marks = entryMarksOf(entry.id, roomId || undefined);
  if (marks?.teammate !== undefined) return { permissionCeiling: ceilingCarrying(marks)! };
  return {};
}

/**
 * The ceiling a turn answering several messages runs under: every author's bound holds at once (a
 * list ceiling, resolved by the runtime to the strictest). Empty when no author is bounded.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers.
 * @param inSpaceRoom - Whether the turn is in a local copy of a space's channel.
 * @param roomId - The local room the turn answers in, which a teammate's mark names.
 */
export function ceilingForEntries(
  authors: AuthorRegistry,
  entries: readonly (Pick<RoomEntry, 'id' | 'authorId'> & { roomId?: string })[],
  inSpaceRoom = false,
  roomId = ''
): { permissionCeiling?: TurnPermissionCeiling } {
  const bounds = entries.flatMap((entry): TurnPermissionBound[] => {
    const one = ceilingForEntry(authors, entry, inSpaceRoom, roomId).permissionCeiling;
    if (one === undefined) return [];
    return Array.isArray(one) ? [...one] : [one as TurnPermissionBound];
  });
  if (bounds.length === 0) return {};
  return { permissionCeiling: bounds.length === 1 ? bounds[0]! : bounds };
}

/** A message a turn answers or was shown, with what says where its words came from. */
type AnsweredEntry = Pick<RoomEntry, 'id' | 'authorId'> & {
  body?: Pick<RoomEntry['body'], 'via'>;
};

/**
 * Whether any of these messages came from outside the team (DOR-4023): a stranger on a bridged
 * chat (or an author nobody can resolve), a mini app's post (kept with the outsider mark), a
 * comment a mini app forwarded (`via`: its page wrote the request), or a post held to the default
 * for who was calling (a network sign-in). Another agent's own post is not: it is inside the team.
 * But one it wrote from a chat that had read outside words carries them on (marks spread through
 * agent hops), so the turn it wakes counts them too.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - For the turn's outside-words note, every message it answers AND every message
 *   its context showed (`marksForShown` in `context-entries.ts`, DOR-4144); for
 *   {@link answersUntrustedText}, only the messages it answers.
 * @param roomId - The room, to read a post's kept marks.
 */
export function answersOutsideWords(
  authors: AuthorRegistry,
  entries: readonly AnsweredEntry[],
  roomId?: string
): boolean {
  return (
    entries.some(
      (entry) =>
        isEntryAuthorExternal(authors, entry.authorId) || roomPostCarriesOutsideWords(entry.id)
    ) || entriesHoldOutsideWords(entries, roomId)
  );
}

/**
 * Whether any message a turn answers was written by someone who is neither the owner nor one of our
 * agents: a person on a linked chat app, an author nobody can resolve, a teammate in a shared
 * space, or a mini app (its reply, which is signed as the owner and kept with a mark, or a comment
 * it forwarded). Read from who wrote each message, so an agent of ours passing on marked work does
 * not count.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers.
 * @param owner - The room subsystem's authoritative owner predicate.
 * @param inSpaceRoom - Whether the turn is in a local copy of a space's channel.
 * @param roomId - The room, to read a post's kept marks.
 */
export function answersSomeoneElse(
  authors: AuthorRegistry,
  entries: readonly AnsweredEntry[],
  owner: (authorId: string) => boolean,
  inSpaceRoom = false,
  roomId?: string
): boolean {
  const records = authors.getMany(entries.map((entry) => entry.authorId));
  return entries.some(
    (entry) =>
      entry.body?.via !== undefined ||
      isEntryAuthorExternal(authors, entry.authorId) ||
      isUnknownSpaceAgentPost(authors, entry, inSpaceRoom, roomId) ||
      (records.get(entry.authorId)?.kind === 'human' &&
        (!owner(entry.authorId) || entriesHoldOutsideWords([entry], roomId)))
  );
}

/**
 * Whether a post's outside words are its writer chats' alone, by its own record: the note kept as
 * it was written, or the outsider mark kept with it, and no hold for who was calling, which no
 * writer chat explains (spec `fewer-asks` §8.2.1).
 *
 * @param entryId - The post.
 * @param roomId - The room, to read the post's kept marks.
 */
export function postCarriesWriterWords(entryId: string, roomId: string): boolean {
  if (entryHeldToDefault(entryId, roomId)) return false;
  return roomPostCarriesOutsideWords(entryId) || entryMarksOf(entryId, roomId)?.outsider === true;
}

/**
 * Whether any message a turn answers was written by anyone but a person on this machine: anything
 * from outside the team ({@link answersOutsideWords}), or another agent's post. Not about level: it
 * keeps the runtime from running those words as a command or expanding a file reference in them.
 *
 * @param authors - The registry holding the stored author records.
 * @param entries - Every message the turn answers.
 * @param roomId - The room, to read a post's kept marks.
 */
export function answersUntrustedText(
  authors: AuthorRegistry,
  entries: readonly AnsweredEntry[],
  roomId?: string
): boolean {
  return (
    answersOutsideWords(authors, entries, roomId) ||
    entries.some((entry) => authors.getMany([entry.authorId]).get(entry.authorId)?.kind === 'agent')
  );
}
