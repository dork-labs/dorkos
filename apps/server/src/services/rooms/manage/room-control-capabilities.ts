/**
 * A person's controls over their own room as capabilities the mount serves on the paths the app
 * always used (DOR-4978):
 *
 * | Capability            | Path                                               |
 * | --------------------- | -------------------------------------------------- |
 * | `rooms.remove_member` | `DELETE /api/rooms/{id}/members/{authorId}`        |
 * | `rooms.halt`          | `POST /api/rooms/{id}/halt`                        |
 * | `rooms.halt_agent`    | `POST /api/rooms/{id}/halt/{authorId}`             |
 * | `rooms.promote_hold`  | `POST /api/rooms/{id}/holds/{authorId}/promote`    |
 *
 * ## Who may: the room's own caller check
 *
 * Each asks the room routes' own caller (`http.roomCaller`), so the mount runs the resolver the
 * hand routes ran, on the real request, and the room service decides as before: **room first,
 * then caller, then target.** A caller who is not on the room's roster gets the hand routes'
 * `404 room_not_found`, the same answer as a room that does not exist, before anything says who
 * may act; then only a person may halt, promote or remove (`403`). There is no permission area
 * and no MCP tool: these were hand routes no agent was meant to drive.
 *
 * **From the network** (`network: 'handler-rules'`, no rule of its own): a signed-in person on
 * another device reaches them, as the hand routes let them through at the chat level
 * (`http/hand-routes/network-reach.baseline.json`). The mount's own `not_from_network` line
 * never runs for them, so nothing answers before the room check.
 *
 * **Audit:** each call leaves one row naming the actor (the request's own audit actor), the room
 * and, where there is one, the target author; a refused call is recorded too, with the room's
 * refusal code. The trail's writer comes from boot (`deps.roomControlAudit`), since the rooms
 * domain may not import it. A caller the room resolver refuses before the handler (an agent
 * token that does not verify, a write with no session) is answered by the mount and leaves only
 * the registry's own row.
 *
 * @module server/services/rooms/manage/room-control-capabilities
 */
import { z } from 'zod';
import { HaltRoomResponseSchema, PromoteHoldResponseSchema } from '@dorkos/shared/room-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RoomCallerFact } from '../../core/capabilities/context/room-caller.js';
import type { AuditOperation } from '@dorkos/shared/audit-schemas';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { requireRoomDeps } from '../service/room-capability-answers.js';
import { RoomError } from '../room-errors.js';
import { RoomFileChangedError } from '../repo/room-write-refusals.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /**
     * Writes one audit row (the trail's `recordAudit`) for a person's room controls, handed over
     * at boot (`startup/.../route-door-deps.ts`): the rooms domain may not import the trail.
     */
    roomControlAudit?: (input: RecordAuditInput) => unknown;
  }
}

/** Why these controls need no permission area. */
const AREA_NOTE = 'a person’s own room; the room refuses an agent itself';

/** What every control shares: the room's own caller, reached from the network as before. */
const CONTROL = {
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
} as const;

/** The room ids in a path, as the hand routes named them. */
const RoomInput = z.object({ roomId: z.string().min(1) });
/** A room and one of its members. */
const MemberInput = RoomInput.extend({ authorId: z.string().min(1) });

/**
 * The room routes' caller, which only the HTTP doors hand over: these controls have no other door.
 *
 * @param roomCaller - The handler context's room caller.
 */
function callerOf(roomCaller: RoomCallerFact | undefined): RoomCallerFact {
  if (!roomCaller) {
    throw new CapabilityToolError({
      code: 'room_caller_required',
      error: 'Do this from the DorkOS app.',
    });
  }
  return roomCaller;
}

/** One room write's audit row: what it did, and to whom or to what. */
export interface RoomWriteRow {
  /** The audit action, e.g. `rooms.halted`. */
  readonly action: `rooms.${string}`;
  /** The broad kind of operation. */
  readonly operation: AuditOperation;
  /** The room acted in. */
  readonly roomId: string;
  /** The member acted on, when there is one. */
  readonly authorId?: string;
  /** The document on the room's canvas acted on, when there is one (and no member). */
  readonly documentId?: string;
  /** One line for the log. */
  readonly summary: string;
}

/**
 * Run one room write and record it, refused or not: the actor is the request's own audit actor,
 * the target the room, one of its members or a document on its canvas, and a refusal keeps the
 * room's code.
 *
 * @param recordAudit - The trail's writer, as boot handed it over.
 * @param row - What the row names.
 * @param run - The room service call.
 */
export async function recordedRoomWrite<T>(
  recordAudit: CapabilityDeps['roomControlAudit'],
  row: RoomWriteRow,
  run: () => T | Promise<T>
): Promise<T> {
  const target = row.authorId
    ? { type: 'room-member', id: row.authorId, containerId: row.roomId }
    : row.documentId
      ? { type: 'room-canvas-document', id: row.documentId, containerId: row.roomId }
      : { type: 'room', id: row.roomId };
  const base = { action: row.action, operation: row.operation, target, summary: row.summary };
  try {
    const result = await run();
    recordAudit?.({ ...base, outcome: 'ok' });
    return result;
  } catch (err) {
    const refused = err instanceof RoomError || err instanceof RoomFileChangedError;
    recordAudit?.({
      ...base,
      outcome: refused ? 'refused' : 'failed',
      error: refused ? err.code : 'internal_error',
    });
    throw err;
  }
}

const ROOM_404 = {
  description: '`room_not_found`: no such room, or the caller isn’t on its roster.',
};
const NOT_A_PERSON = {
  description: 'The caller is not a person: agents do not stop or reorder each other.',
};

/** `rooms.remove_member`: take a member out of a room. */
const removeMemberCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.remove_member',
  title: 'Remove a member from a room',
  description:
    "Take one member out of a room. Also drops that member's per-room chat binding. Only a person.",
  input: MemberInput,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/rooms/{id}/members/{authorId}',
      params: { id: 'roomId', authorId: 'authorId' },
      success: 204,
      roomCaller: true,
    },
  },
  httpErrors: { 403: NOT_A_PERSON, 404: ROOM_404 },
  invoke: (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = callerOf(context.roomCaller);
    return recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.member_removed',
        operation: 'remove',
        roomId: input.roomId,
        authorId: input.authorId,
        summary: 'Removed a member from a room',
      },
      () => rooms.removeMember(input.roomId, caller.viewer(), input.authorId)
    );
  },
});

/** `rooms.halt`: stop every agent turn running in a room. */
const haltCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.halt',
  title: 'Stop every turn in a room',
  description:
    'Stop every agent turn running in this room and leave one notice everyone can see. A ' +
    'control, never inferred from a message. Only a person. Allowed on an archived room.',
  input: RoomInput,
  output: HaltRoomResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/halt',
      params: { id: 'roomId' },
      roomCaller: true,
    },
  },
  httpErrors: { 403: NOT_A_PERSON, 404: ROOM_404 },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = callerOf(context.roomCaller);
    const stopped = await recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.halted',
        operation: 'execute',
        roomId: input.roomId,
        summary: 'Stopped every turn in a room',
      },
      () => rooms.haltRoom(input.roomId, caller.viewer())
    );
    return { stopped };
  },
});

/** `rooms.halt_agent`: stop one agent's turn in a room. */
const haltAgentCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.halt_agent',
  title: 'Stop one agent in a room',
  description:
    'Stop one agent’s turn in this room and leave the others working. Only a person. ' +
    'Allowed on an archived room.',
  input: MemberInput,
  output: HaltRoomResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/halt/{authorId}',
      params: { id: 'roomId', authorId: 'authorId' },
      roomCaller: true,
    },
  },
  httpErrors: {
    403: NOT_A_PERSON,
    404: {
      description:
        '`room_not_found`: no such room, or the caller isn’t on its roster; ' +
        '`member_not_found`: no such agent on its roster.',
    },
  },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = callerOf(context.roomCaller);
    const stopped = await recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.agent_halted',
        operation: 'execute',
        roomId: input.roomId,
        authorId: input.authorId,
        summary: 'Stopped one agent in a room',
      },
      () => rooms.haltAgent(input.roomId, input.authorId, caller.viewer())
    );
    return { stopped };
  },
});

/** `rooms.promote_hold`: ask for this room to be the next one an agent answers. */
const promoteHoldCapability = defineCapability({
  ...CONTROL,
  id: 'rooms.promote_hold',
  title: 'Ask for this room to be answered first',
  description:
    'Move this room’s waiting message to the front of one busy agent’s queue. It reorders and ' +
    'never interrupts. `promoted: false` means nothing was waiting. Only a person.',
  input: MemberInput,
  output: PromoteHoldResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/rooms/{id}/holds/{authorId}/promote',
      params: { id: 'roomId', authorId: 'authorId' },
      roomCaller: true,
    },
  },
  httpErrors: { 403: NOT_A_PERSON, 404: ROOM_404 },
  invoke: async (deps, input, context) => {
    const rooms = requireRoomDeps(deps);
    const caller = callerOf(context.roomCaller);
    const promoted = await recordedRoomWrite(
      deps.roomControlAudit,
      {
        action: 'rooms.hold_promoted',
        operation: 'modify',
        roomId: input.roomId,
        authorId: input.authorId,
        summary: 'Asked for a room to be answered first',
      },
      () => rooms.promoteHold(input.roomId, input.authorId, caller.viewer())
    );
    return { promoted };
  },
});

/** A person's room controls, appended to the rooms domain. */
export const roomControlCapabilities = [
  removeMemberCapability,
  haltCapability,
  haltAgentCapability,
  promoteHoldCapability,
];
