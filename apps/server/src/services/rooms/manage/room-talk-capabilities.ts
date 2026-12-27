/**
 * Talking in a room, as capabilities the mount serves on the paths the app always used
 * (DOR-4978):
 *
 * | Capability              | Path                                             |
 * | ----------------------- | ------------------------------------------------ |
 * | `rooms.post_message`    | `POST /api/rooms/{id}/entries`                   |
 * | `rooms.reply_in_thread` | `POST /api/rooms/{id}/threads`                   |
 * | `rooms.toggle_reaction` | `POST /api/rooms/{id}/entries/{entryId}/reactions` |
 *
 * **Each answers `202` and the entry's identity.** The entry itself, or its new reactions, reach
 * every reader over the room's event stream, the poster included, so there is one way in for all.
 *
 * **Who it is from is the server's answer**, never the body's: the room routes' own caller, asked
 * after the input was read. A verified agent posts as itself, and a token nobody can verify is
 * refused.
 *
 * **What a post's turns may do** (`turn-limit`): each one a post starts runs under the bound the
 * server works out for its caller (`callerFacts: ['turnLaunch']`). A reaction starts no turn.
 *
 * **Audit:** a person's own message or reaction that landed leaves no row, as it always did
 * (`personCallsUnrecorded`): the room's log is the record. A row that is written (an agent's, a
 * refused one) says that it happened and by whom, never the room, the text or the emoji.
 *
 * @module server/services/rooms/manage/room-talk-capabilities
 */
import { z } from 'zod';
import {
  PostThreadReplyRequestSchema,
  PostToRoomRequestSchema,
  PostToRoomResponseSchema,
  ToggleReactionRequestSchema,
  ToggleReactionResponseSchema,
  type PostToRoomResponse,
} from '@dorkos/shared/room-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { roomCallerOf } from '../doors/room-door-caller.js';
import type { PostedEntry } from '../index.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';

/** What every one shares: no permission area, and reached from the network as before. */
const TALK = {
  tier: 'act',
  area: null,
  areaNote: 'a room the caller is in; the room asks for membership itself',
  network: 'handler-rules',
  personCallsUnrecorded: true,
} as const;

/** What the card of a held message shows: the room by its name, the words, and any files. */
const MESSAGE_CARD = {
  approvalDisplayFields: ['roomId', 'text', 'attachmentIds'],
  approvalSubject: { field: 'roomId', kind: 'room' },
} as const;

const RoomIdField = z.string().min(1).describe('The room, by its id.');

const NO_ROOM = {
  description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
};
const ARCHIVED = { description: 'The room is archived (`room_archived`).' };

/** One message, as either door carries it. */
interface Message {
  readonly roomId: string;
  readonly text: string;
  readonly sessionId?: string;
  readonly attachmentIds?: string[];
  /** The entry it hangs off, for a reply. */
  readonly replyTo?: string;
}

/**
 * The `202` body: the entry's identity, and who it reached. `triggered` and `skipped` are left
 * out, never empty, when nothing knows who the message reached.
 *
 * @param entry - The entry as the room kept it.
 */
function accepted(entry: PostedEntry): PostToRoomResponse {
  return {
    accepted: true,
    entryId: entry.id,
    seq: entry.seq,
    ...(entry.dispatch
      ? { triggered: entry.dispatch.triggered, skipped: entry.dispatch.skipped }
      : {}),
  };
}

/**
 * Post one message as the caller, its turns under the caller's own bound.
 *
 * @param deps - The registry's shared dependency bag.
 * @param context - The handler context.
 * @param id - The capability asking.
 * @param message - The message.
 */
function postAs(
  deps: CapabilityDeps,
  context: CapabilityHandlerContext,
  id: string,
  message: Message
): PostToRoomResponse {
  const rooms = requireRoomDeps(deps);
  const caller = roomCallerOf(context, id);
  const launch = context.request?.callerFacts?.turnLaunch;
  // Without the server's answer there is no bound to start a turn under.
  if (!launch) {
    throw new CapabilityToolError({
      code: 'room_caller_required',
      error: 'Do this from the DorkOS app.',
    });
  }
  const { id: authorId, kind } = caller.author;
  const { roomId, text, sessionId, attachmentIds, replyTo } = message;
  const bound = launch.roomPostBound(rooms.getRoom(roomId, caller.viewer())?.kind, kind);
  return accepted(
    rooms.post(
      roomId,
      caller.viewer(),
      { authorId, text, sessionId, attachmentIds, ...(replyTo !== undefined ? { replyTo } : {}) },
      kind === 'agent',
      bound
    )
  );
}

/** `rooms.post_message`: post to a room. */
const postMessageCapability = defineCapability({
  ...TALK,
  ...MESSAGE_CARD,
  id: 'rooms.post_message',
  title: 'Post to a room',
  description:
    'Answers 202 with the entry’s identity and who it reached. The entry itself reaches every ' +
    'reader, the poster included, over `GET /api/rooms/{id}/events`. Who it is from is the ' +
    'caller the server resolved, never the body: a verified agent posts as itself. Every agent ' +
    'member the message addresses is then started, within the room’s limits, and their replies ' +
    'arrive on the same stream.',
  input: PostToRoomRequestSchema.extend({ roomId: RoomIdField }),
  output: PostToRoomResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/entries',
      params: { id: 'roomId' },
      success: 202,
      roomCaller: 'after-input',
      callerFacts: ['turnLaunch'],
    },
  },
  httpErrors: {
    400: { description: 'The body is not one this accepts (`invalid_request`).' },
    404: NO_ROOM,
    409: ARCHIVED,
  },
  invoke: async (deps, input, context) => postAs(deps, context, 'rooms.post_message', input),
});

/** `rooms.reply_in_thread`: reply to a message, inside its thread. */
const replyInThreadCapability = defineCapability({
  ...TALK,
  ...MESSAGE_CARD,
  id: 'rooms.reply_in_thread',
  title: 'Reply inside a thread',
  description:
    'A thread is the replies to one message in this room, so there is nothing to open first: ' +
    'this posts the first reply and every later one. It follows the same rules as a post. One ' +
    'level only: a reply to a reply is refused (`invalid_request`). Answers 202 with the ' +
    'entry’s identity; the entry itself arrives on the room’s event stream.',
  input: PostThreadReplyRequestSchema.extend({ roomId: RoomIdField }),
  output: PostToRoomResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/threads',
      params: { id: 'roomId' },
      success: 202,
      roomCaller: 'after-input',
      callerFacts: ['turnLaunch'],
    },
  },
  httpErrors: {
    400: {
      description:
        'The body is not one this accepts, or the message is itself a reply (`invalid_request`).',
    },
    404: { description: 'No such room, not a member of it, or no such message in it.' },
    409: ARCHIVED,
  },
  invoke: async (deps, { rootEntryId, ...input }, context) =>
    postAs(deps, context, 'rooms.reply_in_thread', { ...input, replyTo: rootEntryId }),
});

/** `rooms.toggle_reaction`: put one emoji on a message, or take it back. */
const toggleReactionCapability = defineCapability({
  ...TALK,
  id: 'rooms.toggle_reaction',
  title: 'React to a message, or take it back',
  description:
    'One emoji per person per message, however often anyone asks. With no `on` this flips it, ' +
    'as a click does, so **never retry a bare flip**: sending it twice undoes it. Send ' +
    '`"on": true` or `"on": false` to name the state you want, which is safe to repeat. ' +
    'Answers 202 with which way it went; the message’s whole set of reactions arrives on ' +
    '`GET /api/rooms/{id}/events`, and that is the one to trust. A reaction starts no turn, ' +
    'writes no message and sends no notice. An agent whose message it lands on hears of it on ' +
    'its next turn. An agent may react too.',
  input: ToggleReactionRequestSchema.extend({
    roomId: RoomIdField,
    entryId: z.string().min(1).describe('The message, by its entry id.'),
  }),
  output: ToggleReactionResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/entries/{entryId}/reactions',
      params: { id: 'roomId', entryId: 'entryId' },
      success: 202,
      roomCaller: 'after-input',
    },
  },
  httpErrors: {
    400: { description: 'The body is not one this accepts, or is not one emoji.' },
    404: { description: 'No such room, not a member of it, or no such message in it.' },
    409: ARCHIVED,
  },
  invoke: async (deps, { roomId, entryId, emoji, on }, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = roomCallerOf(context, 'rooms.toggle_reaction');
    const { reacted, frequents } = rooms.toggleReaction(
      roomId,
      entryId,
      caller.viewer(),
      emoji,
      on
    );
    return { accepted: true as const, entryId, emoji, reacted, frequents };
  },
});

/** Posting, replying and reacting, appended to the rooms domain. */
export const roomTalkCapabilities = [
  postMessageCapability,
  replyInThreadCapability,
  toggleReactionCapability,
];
