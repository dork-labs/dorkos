/**
 * `api.rooms` on the capability mount (DOR-3017, DOR-4978, once hand routes): a mini app's page
 * reads and replies in room threads as the signed-in person.
 *
 * | Capability                       | Path                                                           |
 * | -------------------------------- | -------------------------------------------------------------- |
 * | `extensions.list_rooms`          | `GET /api/extensions/{id}/rooms`                               |
 * | `extensions.get_room_thread`     | `GET /api/extensions/{id}/rooms/{roomId}/threads/{entryId}`    |
 * | `extensions.get_room_unread`     | `GET /api/extensions/{id}/rooms/{roomId}/unread`               |
 * | `extensions.reply_in_room`       | `POST /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/replies` |
 * | `extensions.mark_room_read`      | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor` |
 * | `extensions.get_room_access`     | `GET /api/extensions/{id}/room-access`                         |
 * | `extensions.set_room_access`     | `PUT /api/extensions/{id}/room-access`                         |
 *
 * **`{id}` is the calling mini app**, filled by the client host. Every `rooms` path also needs the
 * mini app turned on, asking for rooms in its manifest, and the room picked for it. Who may call is
 * each door of the `mini-app` bar (`routes/mini-app-caller-doors.ts`), which also records every
 * refused reply. Who the person is comes from the room routes' own resolver, never from a body. The
 * live stream (`…/events`) stays a hand route (`routes/extensions-rooms.ts`).
 *
 * Every reply is in the audit trail with the mini app named. That name is the `{id}` the request
 * carried: a mini app's page code runs in the person's window and could send another id, so the
 * room choice bounds a well-behaved mini app and is not a sandbox (`routes/extensions-rooms-bar.ts`).
 *
 * @module services/extensions/http-capabilities/extension-room-capabilities
 */
import { z } from 'zod';

import { defineCapability, ownRefusals } from '../../core/capabilities/capability-definition.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import type { PersonBarCopy } from '../../../lib/http/person-bar.js';
import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import { RoomThreadEntrySchema } from '../../core/openapi/served-streams-openapi.js';
import { declaresBridgeCapability } from '@dorkos/shared/extension-approval-schemas';
import {
  allowedRoomIds,
  ROOM_ACCESS_MAX,
  setAllowedRooms,
} from '../rooms/extension-room-access.js';
import {
  ExtensionRoomError,
  THREAD_REPLIES_MAX,
  UNREAD_THREADS_MAX,
} from '../rooms/extension-room-threads.js';
import { ReplyBodySchema } from './extension-call-bodies.js';
import {
  extensionCallDepsOf,
  listedIds,
  personCallerOf,
  type ExtensionCallDeps,
} from './extension-call-deps.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  extensionPersonDepsOf,
  type ExtensionPersonDeps,
} from './extension-person-capabilities.js';
import { allowingIsHeld, POWER_HOLD_FACTS, POWER_HOLD_REFUSALS } from './extension-power-hold.js';
import { SDK_REFUSALS, sdkRefused } from './extension-sdk-refusals.js';

/** Why these need no permission area. */
const AREA_NOTE = 'the person’s own rooms through one mini app; an agent uses the room tools';

/** What every `rooms` path needs, said once. */
const ROOM_RULES =
  'The mini app must be turned on, ask for rooms in its manifest (`capabilities.rooms`) and ' +
  'have the room picked for it. Only the person may call it: a caller that presents an agent ' +
  'identity is refused. The `id` is the one the request carries, so the room choice bounds a ' +
  'well-behaved mini app; it is not a sandbox.';

/** What the two writes add on top of {@link ROOM_RULES}. */
const WRITE_RULES =
  'A write must come from the person’s own window of DorkOS: an `Origin` DorkOS serves and the ' +
  'window’s `X-Client-Id`, with the person’s browser session once an owner exists. Nothing ' +
  'relayed, and no agent or approval token.';

/** What the person bar says when it refuses a room-access change. */
const ROOM_ACCESS_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'which rooms a mini app uses',
  agent: 'Nothing changed. Only a person can choose which rooms a mini app uses.',
};

const id = z
  .string()
  .regex(SAFE_EXT_ID)
  .describe('The calling mini app’s id, filled in by the app’s host code.');
const roomInput = z.object({ id, roomId: z.string().describe('The room’s id.') });
const threadInput = roomInput.extend({
  entryId: z.string().describe('The thread’s root entry.'),
});

const RoomRefSchema = z
  .object({
    id: z.string().describe('The room’s id.'),
    title: z.string().describe('Its name, such as `#marketing`.'),
  })
  .openapi('ExtensionRoomRef');

const RoomThreadSchema = z
  .object({
    roomId: z.string(),
    roomTitle: z.string().describe('The room’s name, such as `#marketing`.'),
    root: RoomThreadEntrySchema.describe('The message the thread hangs off.'),
    replies: z
      .array(RoomThreadEntrySchema)
      .describe(`The newest replies, oldest first (at most ${THREAD_REPLIES_MAX}).`),
    unreadCount: z
      .number()
      .int()
      .describe('Replies from anyone but the person that they have not read.'),
  })
  .openapi('ExtensionRoomThread');

const RoomIdsSchema = z
  .object({
    roomIds: z
      .array(z.string())
      .max(ROOM_ACCESS_MAX)
      .describe(`The rooms the person picked for this mini app (at most ${ROOM_ACCESS_MAX}).`),
  })
  .openapi('ExtensionRoomAccess');

const refusals = ownRefusals({
  ...SDK_REFUSALS,
  ROOM_CALL_FAILED: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'DorkOS could not do that. Try again.',
    when: 'DorkOS could not do that; try again',
  },
  ROOM_REPLY_NOT_POSTED: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'The reply was not posted. Try again.',
    when: 'the reply could not be posted; try again',
  },
  ROOM_TOO_MANY_THREADS: {
    status: 400,
    code: 'invalid_request',
    detail: `Ask about at most ${UNREAD_THREADS_MAX} threads at once.`,
    when: `more than ${UNREAD_THREADS_MAX} threads`,
  },
});

/** Run one room call; a refusal goes out in the SDK's words, anything else as a failure. */
function run<T>(capabilityId: string, call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof ExtensionRoomError) throw sdkRefused(error, refusals.refuse);
    logUnexpectedFailure(capabilityId, error);
    throw refusals.refuse('ROOM_CALL_FAILED');
  }
}

/** The bar every read of a room declares. */
const ROOM_READ = { method: 'get', callerBar: 'mini-app', miniAppDoor: 'room-read' } as const;

/** `extensions.list_rooms`: the rooms a mini app may use. */
const listRoomsCapability = defineCapability({
  id: 'extensions.list_rooms',
  title: 'List the rooms a mini app may use',
  description:
    'What `api.rooms.listRooms()` calls: the rooms the person picked for this mini app that ' +
    `they can still read. ${ROOM_RULES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id }),
  output: z.object({ rooms: z.array(RoomRefSchema) }),
  httpErrors: refusals.httpErrors,
  surfaces: { http: { ...ROOM_READ, path: '/api/extensions/{id}/rooms' } },
  invoke: async (deps, { id: appId }, { miniApp }) => {
    const viewer = personCallerOf(miniApp).viewer();
    const { threads } = extensionCallDepsOf(deps);
    return run('extensions.list_rooms', () => ({ rooms: threads.listRooms(appId, viewer) }));
  },
});

/** `extensions.get_room_thread`: one thread, with its newest replies. */
const getRoomThreadCapability = defineCapability({
  id: 'extensions.get_room_thread',
  title: 'Read one room thread, for a mini app’s page',
  description:
    'What `api.rooms.readThread()` calls: the root message, its newest replies oldest first, ' +
    `and how many the person has not read. ${ROOM_RULES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: threadInput,
  output: RoomThreadSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: { ...ROOM_READ, path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}' },
  },
  invoke: async (deps, { id: appId, roomId, entryId }, { miniApp }) => {
    const viewer = personCallerOf(miniApp).viewer();
    const { threads } = extensionCallDepsOf(deps);
    return run('extensions.get_room_thread', () => {
      const thread = threads.readThread(appId, viewer, roomId, entryId);
      return { ...thread, replies: [...thread.replies] };
    });
  },
});

/** `extensions.get_room_unread`: unread replies per thread. */
const getRoomUnreadCapability = defineCapability({
  id: 'extensions.get_room_unread',
  title: 'Count unread replies per thread, for a mini app’s page',
  description:
    'What `api.rooms.unreadCounts()` calls. A thread the person cannot read, or that does not ' +
    `exist, is left out of \`counts\`. ${ROOM_RULES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: roomInput.extend({
    threads: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe(`The threads’ root entry ids, comma-separated (at most ${UNREAD_THREADS_MAX}).`),
  }),
  output: z.object({ counts: z.record(z.string(), z.number().int()) }),
  httpErrors: refusals.httpErrors,
  surfaces: { http: { ...ROOM_READ, path: '/api/extensions/{id}/rooms/{roomId}/unread' } },
  invoke: async (deps, { id: appId, roomId, threads: asked }, { miniApp }) => {
    const viewer = personCallerOf(miniApp).viewer();
    const ids = listedIds(asked);
    if (ids.length > UNREAD_THREADS_MAX) throw refusals.refuse('ROOM_TOO_MANY_THREADS');
    const { threads } = extensionCallDepsOf(deps);
    return run('extensions.get_room_unread', () => ({
      counts: threads.unreadCounts(appId, viewer, roomId, ids),
    }));
  },
});

/** `extensions.reply_in_room`: reply in a thread as the person. */
const replyInRoomCapability = defineCapability({
  id: 'extensions.reply_in_room',
  title: 'Reply in a room thread as the person, from a mini app’s page',
  description:
    'What `api.rooms.reply()` calls. The reply is the person’s, in their own name, and only in ' +
    'a room on this computer: never a bridged room or one mirrored to another server. ' +
    'Every reply, and every refused one, is in the audit trail with the mini app named. ' +
    `${ROOM_RULES} ${WRITE_RULES}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: threadInput.extend({ reply: ReplyBodySchema }),
  output: RoomThreadEntrySchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}/replies',
      success: 201,
      callerBar: 'mini-app',
      miniAppDoor: 'room-reply',
      bodyField: 'reply',
    },
  },
  invoke: async (deps, { id: appId, roomId, entryId, reply }, { miniApp, request }) => {
    const { appName, viewer } = personCallerOf(miniApp);
    const seen = viewer();
    const app = { id: appId, name: appName };
    const { threads, audit } = extensionCallDepsOf(deps);
    try {
      // From the network the reply says so on its row (DOR-3037); a request that says neither does.
      const held = request?.networkTurnHeld !== false;
      const posted = threads.reply(appId, seen, roomId, entryId, reply.text, held);
      audit.reply(app, roomId, posted.id, 'ok');
      return posted;
    } catch (error) {
      if (error instanceof ExtensionRoomError) {
        audit.reply(app, roomId, entryId, 'refused', error.code);
        throw sdkRefused(error, refusals.refuse);
      }
      logUnexpectedFailure('extensions.reply_in_room', error);
      audit.reply(app, roomId, entryId, 'failed');
      throw refusals.refuse('ROOM_REPLY_NOT_POSTED');
    }
  },
});

/** `extensions.mark_room_read`: move the person's read position to the thread's newest reply. */
const markRoomReadCapability = defineCapability({
  id: 'extensions.mark_room_read',
  title: 'Mark a room thread read, from a mini app’s page',
  description:
    'What `api.rooms.markRead()` calls: moves the person’s read position in the thread to its ' +
    `newest reply. Sends no body. ${ROOM_RULES} ${WRITE_RULES}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: threadInput,
  output: z.null(),
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor',
      success: 204,
      callerBar: 'mini-app',
      miniAppDoor: 'room-cursor',
    },
  },
  invoke: async (deps, { id: appId, roomId, entryId }, { miniApp }) => {
    const viewer = personCallerOf(miniApp).viewer();
    const { threads } = extensionCallDepsOf(deps);
    run('extensions.mark_room_read', () => threads.markRead(appId, viewer, roomId, entryId));
    return null;
  },
});

const NOT_INSTALLED = {
  ROOM_ACCESS_NO_MINI_APP: {
    status: 404,
    code: 'not_found',
    detail: 'No mini app named {id}.',
    when: 'no such mini app',
  },
} as const;

/** What a bad id is told, on the two room-access paths. */
const BAD_ID = 'Use a valid mini app ID.';

const accessReadRefusals = ownRefusals({
  ...NOT_INSTALLED,
  ROOM_ACCESS_PERSON_ONLY: {
    status: 403,
    code: 'person_only',
    detail: 'Only the person can see which rooms a mini app uses.',
    when: 'an agent asked',
  },
});

/** `extensions.get_room_access`: the rooms the person picked. */
const getRoomAccessCapability = defineCapability({
  id: 'extensions.get_room_access',
  title: 'Read which rooms a mini app may use',
  description:
    'The rooms the person picked for this mini app in Settings. Withheld from agents: the ids ' +
    'can name private rooms an agent is not in.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id }),
  output: RoomIdsSchema,
  httpErrors: accessReadRefusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/room-access',
      inputRefusal: { detail: BAD_ID },
    },
  },
  invoke: async (deps, { id: appId }, { agentIdentityPresented }) => {
    if (agentIdentityPresented) throw accessReadRefusals.refuse('ROOM_ACCESS_PERSON_ONLY');
    if (!extensionPersonDepsOf(deps).manager.get(appId)) {
      throw accessReadRefusals.refuse('ROOM_ACCESS_NO_MINI_APP');
    }
    return { roomIds: [...allowedRoomIds(appId)] };
  },
});

const accessWriteRefusals = ownRefusals({
  ...NOT_INSTALLED,
  ...POWER_HOLD_REFUSALS,
  ROOM_ACCESS_NOT_ASKED: {
    status: 400,
    code: 'invalid_request',
    detail: 'This mini app doesn’t ask for rooms. Add "capabilities": { "rooms": true }.',
    when: 'the mini app does not ask for rooms',
  },
  ROOM_ACCESS_NOT_IN_ROOM: {
    status: 400,
    code: 'invalid_request',
    detail: 'Pick only rooms you are in.',
    when: 'a room the person is not in',
  },
});

/** The mini app, once it is installed and asks for rooms. */
function askingForRooms({ manager }: ExtensionPersonDeps, appId: string) {
  const record = manager.get(appId);
  if (!record) throw accessWriteRefusals.refuse('ROOM_ACCESS_NO_MINI_APP');
  if (!declaresBridgeCapability(record.manifest, 'rooms')) {
    throw accessWriteRefusals.refuse('ROOM_ACCESS_NOT_ASKED');
  }
  return record;
}

/** Only rooms the person is in: a mini app reads with the person's own membership. */
function requireInEach(
  { isIn }: ExtensionCallDeps,
  roomIds: readonly string[],
  viewer: RoomViewer | undefined
): void {
  if (!viewer) throw new Error('The room caller is unavailable.');
  if (!roomIds.every((roomId) => isIn(roomId, viewer))) {
    throw accessWriteRefusals.refuse('ROOM_ACCESS_NOT_IN_ROOM');
  }
}

/** `extensions.set_room_access`: pick the rooms a mini app may use. */
const setRoomAccessCapability = defineCapability({
  id: 'extensions.set_room_access',
  title: 'Pick the rooms a mini app may use',
  description:
    'Replaces the list. Only rooms the person is in, and only for a mini app that asks for rooms. ' +
    'Behind the person bar, and refused from another device on your network. Giving the mini ' +
    'app a room it did not have waits for "Confirm it’s you" (`428`) once an owner account ' +
    'exists; taking rooms away answers at once. Recorded in the audit trail as a settings change.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id, roomIds: z.array(z.string().min(1)).max(ROOM_ACCESS_MAX) }).strict(),
  output: RoomIdsSchema,
  httpErrors: accessWriteRefusals.httpErrors,
  stepUpHold: {
    action: 'extension.grant',
    readsRequest: true,
    when: ({ id: appId, roomIds }, deps, { request, roomCaller }) => {
      askingForRooms(extensionPersonDepsOf(deps), appId);
      requireInEach(extensionCallDepsOf(deps), roomIds, roomCaller?.viewer());
      const prior = allowedRoomIds(appId);
      const widens = roomIds.some((roomId) => !prior.includes(roomId));
      return widens && allowingIsHeld(request, accessWriteRefusals.refuse);
    },
    statement: (deps, { id: appId, roomIds }) => {
      const { manager } = extensionPersonDepsOf(deps);
      const current = () => ({
        effect: 'extension-room-access',
        snapshot: {
          rooms: allowedRoomIds(appId),
          requested: roomIds,
          manifest: manager.get(appId)?.manifest ?? null,
        },
      });
      const worked = current();
      return {
        target: appId,
        input: worked,
        reason: `Change which rooms ${manager.get(appId)?.manifest.name ?? appId} may use.`,
        boundTo: { worked, current },
      };
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/room-access',
      audience: 'person',
      callerBar: 'person',
      personCopy: ROOM_ACCESS_BAR,
      roomCaller: true,
      roomCallerDoor: 'extension-rooms',
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
      inputRefusal: {
        detail: `Pick at most ${ROOM_ACCESS_MAX} rooms.`,
        fields: { id: BAD_ID },
      },
    },
  },
  invoke: async (deps, { id: appId, roomIds }, { roomCaller }) => {
    requireInEach(extensionCallDepsOf(deps), roomIds, roomCaller?.viewer());
    // Recorded in the audit trail as a settings change by `setAllowedRooms`.
    return { roomIds: setAllowedRooms(appId, roomIds) };
  },
});

/** `api.rooms` and the room-access setting, served on `/api/extensions` by the mount. */
export const extensionRoomCapabilities = [
  listRoomsCapability,
  getRoomThreadCapability,
  getRoomUnreadCapability,
  replyInRoomCapability,
  markRoomReadCapability,
  getRoomAccessCapability,
  setRoomAccessCapability,
] as const;
