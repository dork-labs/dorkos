/**
 * How agents read where a handed-off post came from (DOR-4065). `sharedFromIn` in
 * `handoff-presentation.ts` writes the record; this file only reads it back.
 *
 * People see a handed-off post as the agent's own words, with no "Shared from" line. The post keeps
 * the source chat as metadata ({@link RoomSharedFrom}) that only agents are shown: the agent who
 * posted it gets its own chat's id, link, runtime and how to pass a reply on; any other agent gets
 * only the kind of chat and when, so nobody's private chat is named to others.
 *
 * @module server/services/rooms/handoff/source/shared-from
 */
import type { RoomEntry, RoomSharedFrom, RoomSharedFromKind } from '@dorkos/shared/room-schemas';
import { dorkLinkPath } from '@dorkos/shared/dork-ref';

/**
 * What `post_to_room` writes for what the seat rule let through: the words, the thread, and a
 * hand-off's source when the seat is posting one.
 *
 * @param seat - The seat rule's answer to post.
 */
export function seatPostFields(seat: {
  text: string;
  replyTo?: string;
  sharedFrom?: RoomSharedFrom;
}): { text: string; replyTo?: string; sharedFrom?: RoomSharedFrom } {
  return {
    text: seat.text,
    ...(seat.replyTo !== undefined ? { replyTo: seat.replyTo } : {}),
    ...(seat.sharedFrom !== undefined ? { sharedFrom: seat.sharedFrom } : {}),
  };
}

/**
 * The labels the server wrote on a message, for one line of an agent's room context: a mini app's
 * forwarded comment (DOR-3325) and a hand-off's source (DOR-4065).
 *
 * @param entry - The stored entry.
 * @param readerId - The author id of the agent whose context this is.
 */
export function entryLabels(
  entry: RoomEntry,
  readerId: string
): { via?: { appName: string; itemId: string }; sharedFrom?: string } {
  const { via, sharedFrom } = entry.body;
  return {
    ...(via ? { via: { appName: via.appName, itemId: via.itemId } } : {}),
    ...(sharedFrom ? { sharedFrom: sharedFromLabel(sharedFrom, entry.authorId === readerId) } : {}),
  };
}

/** How each kind reads in a sentence. */
const KIND_WORDS: Record<RoomSharedFromKind, string> = {
  direct: 'direct chat',
  'spin-off': 'spin-off chat',
  'scheduled-task': 'scheduled task run',
  heartbeat: 'heartbeat chat',
  room: 'room chat',
  other: 'chat',
};

/**
 * Where the posting agent finds the source chat's title. It is never stored: rooms code does not
 * read chats (the turn-port boundary), and a stored title would reach every member's app through
 * the entry's body. chat_read decides whether this agent may read that chat, so the line says "if".
 */
const TITLE_HOW =
  'Its title is not kept here. The tool whose name ends in chat_read shows it, by chat id, if you may read that chat.';

/**
 * The source as a rooms tool hands it to the agent reading the post. The chat's title is not here
 * ({@link TITLE_HOW} says where to find it).
 *
 * @param from - The stored source.
 * @param ownPost - Whether the reader is the agent that posted it.
 */
export function sharedFromForAgent(
  from: RoomSharedFrom,
  ownPost: boolean
): Record<string, unknown> {
  const base = { kind: from.kind, draftedAt: from.draftedAt };
  if (!ownPost) return base;
  return {
    ...base,
    chatId: from.sessionId,
    link: dorkLinkPath({ kind: 'chat', id: from.sessionId }),
    ...(from.runtime ? { runtime: from.runtime } : {}),
    findTitle: TITLE_HOW,
    passReplyOn: passReplyOn(from),
  };
}

/** How the posting agent hands a reply under this post back to the chat that wrote it. */
function passReplyOn(from: RoomSharedFrom): string {
  if (from.replies)
    return `Send a reply's gist to that chat with the tool whose name ends in chat_send, to ${from.sessionId}.`;
  return 'No chat message reaches that chat, so handle a reply here.';
}

/**
 * The source as one bracketed label on a line of the agent's room context. Every part is a value
 * DorkOS chose (a kind word, a chat id, a time), so nothing in it can close the label.
 *
 * @param from - The stored source.
 * @param ownPost - Whether the reader is the agent that posted it.
 */
export function sharedFromLabel(from: RoomSharedFrom, ownPost: boolean): string {
  const kind = KIND_WORDS[from.kind];
  if (!ownPost) return `shared from another of their chats (a ${kind}), ${from.draftedAt}`;
  const runtime = from.runtime ? ` on ${from.runtime}` : '';
  return `shared from your ${kind} (chat ${from.sessionId}${runtime}), ${from.draftedAt}. ${TITLE_HOW} ${passReplyOn(from)}`;
}
