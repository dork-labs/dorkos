/**
 * A person's read cursors, as the capabilities the mount serves on
 * `/api/read-cursors/{kind}/{id}` (DOR-4978, team-room-home §D4): moving one
 * (`PUT`, `read-cursors.advance`) and reading it back (`GET`, `read-cursors.get`).
 *
 * ## Whose cursor: always the caller's room author
 *
 * The cursor written is the caller's room author's (`context.roomAuthor`,
 * ADR 261125-114705, amendment 13), never one a path or body names. Unlike the
 * profile writes this is a READ of the author, declared so
 * (`roomAuthorAccess: 'read'`), as the hand route resolved it: a read position
 * is the reader's own bookkeeping, not a word in a room. Only people have read
 * state here, so an agent is refused `person_only`.
 *
 * The hand route's order holds: the path, then the body, then the caller, so a
 * bad path or body answers `400` before anything about who asks. A `room`
 * cursor goes through the room service, the same write the room's own route
 * makes, with its membership checks and broadcast; a room thread's is moved
 * only by the mini app showing it.
 *
 * ## Network
 *
 * A network sign-in marked its own threads read on the hand route, so it
 * declares `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * @module services/identity/doors/read-state-capability
 */
import { z } from 'zod';
import {
  ReadCursorParamsSchema,
  ReadCursorResponseSchema,
  ReadCursorSchema,
  ReadCursorThreadKindSchema,
  SetReadCursorPositionRequestSchema,
  type ReadCursor,
  type ReadCursorThreadKind,
} from '@dorkos/shared/read-cursor-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
  type RoomAuthor,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { roomViewerFor, type RoomViewer } from '../../core/member-checks/member-gate.js';
import { PERSON_DOOR_SENTENCES, roomRefusalCode } from './person-door-refusals.js';

/** What the read-state door needs. */
export interface ReadStateDoorDeps {
  /** The read-cursor store: one person's position in one thread. */
  readonly cursors: {
    get(userId: string, kind: ReadCursorThreadKind, threadId: string): ReadCursor | null;
    advance(
      userId: string,
      kind: ReadCursorThreadKind,
      threadId: string,
      lastReadSeq: number
    ): ReadCursor;
  };
  /** The room service's own cursor write, with its membership checks and broadcast. */
  readonly setRoomCursor: (roomId: string, viewer: RoomViewer, lastReadSeq: number) => void;
  /** Tell the welcome-back greeter a person is here; never throws, never waits. */
  readonly personSeen: (authorId: string) => void;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A person's read cursors, on `/api/read-cursors` (DOR-4978). */
    readStateDoorDeps?: ReadStateDoorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function readStateDepsOf(deps: CapabilityDeps): ReadStateDoorDeps {
  if (!deps.readStateDoorDeps) throw new Error('Read state is unavailable.');
  return deps.readStateDoorDeps;
}

/**
 * The person reading, or the refusal anyone else gets. With no author (any
 * door but the REST path) nothing runs; a refusal from resolving it is the
 * mount's to answer.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function readerOf(context: CapabilityHandlerContext): RoomAuthor {
  if (!context.roomAuthor) {
    throw new CapabilityToolError({
      code: 'NOT_ON_THIS_SURFACE',
      error: 'Read state is reached from the app, not through this door.',
    });
  }
  const author = context.roomAuthor();
  if (author.kind !== 'human') {
    throw new CapabilityToolError({
      code: 'READ_STATE_PEOPLE_ONLY',
      error: PERSON_DOOR_SENTENCES.peopleOnly,
    });
  }
  return author;
}

/**
 * Move a room's cursor through the room service, answering its two refusals in
 * its own words, as the hand route's room mapping did.
 *
 * @param write - The room service call.
 */
function roomCursorWrite(write: () => void): void {
  try {
    write();
  } catch (err) {
    if (roomRefusalCode(err) === 'ROOM_NOT_FOUND') {
      throw new CapabilityToolError({
        code: 'READ_STATE_NO_SUCH_ROOM',
        error: PERSON_DOOR_SENTENCES.noSuchRoom,
      });
    }
    if (roomRefusalCode(err) === 'MEMBER_NOT_FOUND') {
      throw new CapabilityToolError({
        code: 'READ_STATE_NOT_A_MEMBER',
        error: PERSON_DOOR_SENTENCES.notAMember,
      });
    }
    throw err;
  }
}

/** `read-cursors.advance`: move the caller's cursor in one thread. */
export const advanceReadCursorCapability = defineCapability({
  id: 'read-cursors.advance',
  title: 'Mark a thread read',
  description:
    'Move the person’s read position in one thread (a room, a chat or an Inbox item) to ' +
    '`lastReadSeq`. It only moves forward: a lower value changes nothing, so a stale second ' +
    'device cannot un-read a thread. Answers the cursor as it now stands. A write that moves it ' +
    'broadcasts `read_cursor` on `GET /api/events` to the person’s own streams. A `room` cursor ' +
    'goes through the room, so the person must be able to see it and be a member. The cursor is ' +
    'always the caller’s own. Only people have read state: an agent is refused.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own read position, which an agent is refused',
  roomAuthorAccess: 'read',
  input: z
    .object({
      kind: ReadCursorThreadKindSchema.describe('What kind of thread `id` is.'),
      id: z.string().describe('The thread’s id within its kind.'),
      lastReadSeq: z
        .unknown()
        .optional()
        .describe('The position read up to: a whole number, 0 or more.'),
    })
    .catchall(z.unknown()),
  output: ReadCursorSchema,
  surfaces: { http: { method: 'put', path: '/api/read-cursors/{kind}/{id}' } },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`invalid_request`: the path or `lastReadSeq` is not valid.' },
    403: { description: '`person_only`: only people have read state.' },
    404: { description: '`room_not_found` or `not_found`: no such room, or not a member.' },
  },
  invoke: async (deps, input, context) => {
    const doors = readStateDepsOf(deps);
    const { kind, id } = ReadCursorParamsSchema.parse({ kind: input.kind, id: input.id });
    const { lastReadSeq } = SetReadCursorPositionRequestSchema.parse(input);
    const reader = readerOf(context);
    if (kind === 'room-thread') {
      throw new CapabilityToolError({
        code: 'READ_STATE_ROOM_THREAD',
        error: PERSON_DOOR_SENTENCES.roomThread,
      });
    }
    // Told before the write: coming back is measured from the last thing this
    // person did, and the write is about to become it (team-room-home §D5.2).
    doors.personSeen(reader.id);
    if (kind !== 'room') return doors.cursors.advance(reader.id, kind, id, lastReadSeq);
    const viewer = roomViewerFor({ door: 'capability', context }, 'read', { authorId: reader.id });
    roomCursorWrite(() => doors.setRoomCursor(id, viewer, lastReadSeq));
    // Read back: the room service answers a membership, this door a cursor.
    const cursor = doors.cursors.get(reader.id, 'room', id);
    if (!cursor) throw new Error('a room read cursor vanished as it was written');
    return cursor;
  },
});

/**
 * `read-cursors.get`: where the caller left off in one thread, the read half of
 * `read-cursors.advance`. A thread never read answers `{ cursor: null }`, not a
 * `404`: never-read is the state every thread starts in.
 */
export const getReadCursorCapability = defineCapability({
  id: 'read-cursors.get',
  title: 'Read where you left off in a thread',
  description:
    'Where this person left off in one thread (a room, a chat or an Inbox item): the read half ' +
    'of `read-cursors.advance`, and how a screen that has just opened knows where to draw the ' +
    'unread rule. A thread the caller has never read answers `{ "cursor": null }`, which is ' +
    'not the same as a stored `0` (a thread read up to its own beginning). The cursor is always ' +
    'the caller’s own: there is no way to name a user. Only people have read state: an agent ' +
    'is refused. Changes nothing.',
  tier: 'observe',
  area: null,
  areaNote: 'the person’s own read position, which an agent is refused',
  roomAuthorAccess: 'read',
  input: ReadCursorParamsSchema,
  output: ReadCursorResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/read-cursors/{kind}/{id}' } },
  httpErrors: {
    400: { description: '`invalid_request`: an unknown `kind` or an empty `id`.' },
    403: { description: '`person_only`: only people have read state.' },
  },
  invoke: async (deps, { kind, id }, context) => {
    const doors = readStateDepsOf(deps);
    const reader = readerOf(context);
    return { cursor: doors.cursors.get(reader.id, kind, id) };
  },
});

/** A person's read state, served on `/api/read-cursors` by the mount. */
export const readStateDoorDomain: CapabilityDomain = {
  name: 'read-cursors',
  assertDeps: readStateDepsOf,
  capabilities: [getReadCursorCapability, advanceReadCursorCapability],
};
