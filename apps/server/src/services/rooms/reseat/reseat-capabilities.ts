/**
 * The by-hand half of re-seating (Re-seat P0): `rooms.reseat` moves an agent's
 * seat in a room or DM to another Claude account, and `rooms.reseat_options`
 * lists where it could go. The automatic move needs neither; these are for a
 * person who wants to move an agent before it runs out, or to a particular
 * account.
 *
 * **A person, or the seat's own agent within the owner's limits** (Security Must 5,
 * DOR-3145): an agent moves only its own seat, never from a marked turn, only
 * once its account is at 80% or more, and never onto the main account or one
 * kept out of automatic moves. The single check is `mayReseatByHand`, asked by
 * `RoomTurnControl.reseatAgent`; this file only tells it whether the calling
 * turn is marked.
 *
 * @module services/rooms/reseat/reseat-capabilities
 */
import { z } from 'zod';
import { type CapabilityHandlerContext } from '../../core/capabilities/index.js';
import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { lastTurnLevelOf } from '../../core/turn-power/turn-levels.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import { callerViewer } from '../service/room-caller-author.js';
import { answeringAsync, requireRoomDeps } from '../service/room-capability-answers.js';
import { keptMarksOf, marksHold, recordMarkRefused } from '../../core/turn-power/outsider-turn.js';

const roomIdField = z
  .string()
  .describe('The room or DM, by its id — not its #name. You must be able to see it.');
const agentIdField = z
  .string()
  .describe('The agent member whose seat moves, by its author id from the room’s roster.');

/**
 * Whether the calling turn read words from outside the owner's circle, or
 * `undefined` when this process ran no turn under the calling session (the
 * external MCP server, an unknown id), which the move counts as marked: an
 * agent whose turn cannot be read is never taken as clean (Security, DOR-3145).
 */
function callingTurnMarked(context: CapabilityHandlerContext): boolean | undefined {
  if (!context.sessionId || lastTurnLevelOf(context.sessionId) === undefined) return undefined;
  // Another agent's room seat is its config: a gate the Outside text switch never lifts (D9).
  return marksHold(keptMarksOf(context.sessionId, context.identity?.agentPath));
}

/**
 * The calling turn's mark, recording the refusal it causes (spec `fewer-asks` §5.3): an agent
 * asking about its own seat from a marked turn, the one case only the mark refuses.
 */
function markedTurnFor(
  context: CapabilityHandlerContext,
  action: string,
  callerId: string,
  agentId: string
): boolean | undefined {
  const marked = callingTurnMarked(context);
  if (marked === true && callerId === agentId) {
    const turn = { sessionId: context.sessionId, agentPath: context.identity?.agentPath };
    recordMarkRefused(turn, action, 'reseat');
  }
  return marked;
}

/** The by-hand re-seat verbs, appended to the rooms domain. */
export const reseatCapabilities = [
  defineCapability({
    id: 'rooms.reseat_options',
    title: 'See where an agent could move',
    description:
      'List the Claude accounts an agent in a room or DM could move to, best first, with the ' +
      'account it runs on now. Each says whether it can take the agent now and why not. ' +
      'DorkOS credits are never listed: only a person picks them, in the chat itself.',
    tier: 'observe',
    area: null,
    areaNote: 'a read of where an agent could move; the move itself is in Rooms',
    input: z.object({ roomId: roomIdField, agentId: agentIdField }),
    output: z.unknown(),
    surfaces: {
      mcp: {
        toolName: 'reseat_room_agent_options',
        // External only: an agent moving its own seat needs no list (left unnamed, the move takes
        // the best account it may use), and the accounts and their usage stay the owner's view.
        servers: ['external'],
      },
      http: {
        method: 'get',
        path: '/api/rooms/{id}/members/{authorId}/reseat-options',
        params: { id: 'roomId', authorId: 'agentId' },
        roomCaller: true,
      },
    },
    invoke: (deps, input, context) => {
      const rooms = requireRoomDeps(deps);
      // The HTTP doors: the room routes' caller and their refusals, and no turn to read a mark
      // from, as the hand route asked (the mount answers what it throws).
      if (context.roomCaller) {
        return rooms.reseatOptions(input.roomId, input.agentId, context.roomCaller.viewer());
      }
      let viewer: RoomViewer | undefined;
      return answeringAsync(
        () => {
          const called = callerViewer(rooms, context, 'read');
          viewer = called.viewer;
          return rooms.reseatOptions(input.roomId, input.agentId, called.viewer, {
            markedTurn: markedTurnFor(
              context,
              'rooms.reseat_options',
              called.viewer.authorId,
              input.agentId
            ),
          });
        },
        () => viewer?.may('rooms.see_error_detail') ?? false
      );
    },
  }),
  defineCapability({
    id: 'rooms.reseat',
    title: 'Move an agent to another account',
    description:
      'Move an agent’s seat in a room or DM to another Claude account, so it keeps answering ' +
      'there. Its next turn starts fresh on that account, with a summary of where it was, the ' +
      'same power and the same marks. Name an account from the options, or leave it ' +
      'out for the one with the most usage left. The room gets one line saying so. ' +
      'An agent may move only its own seat, once its account is at 80% of its usage or ' +
      'more, and never to the main account or one kept out of automatic moves.',
    tier: 'act',
    area: 'rooms',
    // Not the agent's id: a card shows one resolved subject, the room, and an
    // author id would read as a string of letters.
    approvalDisplayFields: ['roomId', 'account'],
    approvalSubject: { field: 'roomId', kind: 'room' },
    input: z.object({
      roomId: roomIdField,
      agentId: agentIdField,
      account: z
        .string()
        .optional()
        .describe('The account to move to, by id from the options. Left out: the best one.'),
    }),
    output: z.unknown(),
    surfaces: {
      mcp: {
        toolName: 'reseat_room_agent',
        servers: ['in-session', 'external'],
        // Not idempotent: each call starts another fresh session.
        annotations: { idempotentHint: false },
      },
      http: {
        method: 'post',
        path: '/api/rooms/{id}/members/{authorId}/reseat',
        params: { id: 'roomId', authorId: 'agentId' },
      },
    },
    invoke: (deps, input, context) => {
      const rooms = requireRoomDeps(deps);
      let viewer: RoomViewer | undefined;
      return answeringAsync(
        async () => {
          const called = callerViewer(rooms, context, 'write');
          viewer = called.viewer;
          const moved = await rooms.reseatAgent(input.roomId, input.agentId, called.viewer, {
            ...(input.account !== undefined ? { accountId: input.account } : {}),
            markedTurn: markedTurnFor(
              context,
              'rooms.reseat',
              called.viewer.authorId,
              input.agentId
            ),
          });
          return { moved: true, ...moved };
        },
        () => viewer?.may('rooms.see_error_detail') ?? false
      );
    },
  }),
];
