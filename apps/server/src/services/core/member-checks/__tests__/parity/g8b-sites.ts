/**
 * G8b's sites asked for one cell (spec `member-checks` V12, V27): the caller resolved at a door as
 * today, in fresh real rooms, and asked the eight owner decisions G8b moves through the real rooms
 * service and the real refusal wording; or, past the same ladder, `memberMay` for each of G8b's
 * named actions with the member that door's gate hands on.
 */
import { Hono } from 'hono';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { createTestDb } from '@dorkos/test-utils/db';
import { resolveCallerViewer } from '../../../../../routes/room-caller.js';
import { roomErrorResponse } from '../../../../../routes/room-route.js';
import { callerViewer } from '../../../../rooms/service/room-caller-author.js';
import {
  answering,
  answeringAsync,
  isOwnerCaller,
} from '../../../../rooms/service/room-capability-answers.js';
import { CapabilityToolError } from '../../../capabilities/capability-definition.js';
import {
  createRoomSubsystem,
  RoomError,
  RoomRepoConfigUnsafeError,
  setRoomService,
} from '../../../../rooms/index.js';
import { memberGateRuns } from '../../../agent-computer/hub-owned.js';
import { spaceInCall } from '../../../capabilities/index.js';
import type { NamedActionName } from '../../named-actions.js';
import { capabilityCaller, memberGate, memberMay, namedRouteAction } from '../../member-gate.js';
import { capabilityContextOf, requestFactsOf, type ParityCell } from './caller-matrix.js';
import type { Refusal } from './g7-answers.js';
import { routeMemberMay } from './g7-sites.js';
import type { G8bDoorAnswer, G8bGate, G8bWording } from './g8b-answers.js';
import { enterPosture, type ParityWorld } from './posture.js';

/** The door: a route (`resolveCallerViewer`), or a capability (`callerViewer`). */
export type G8bDoor = 'route' | 'capability';

/** G8b's seven named actions, in the order `memberG8b` answers them. */
export const G8B_ACTIONS = [
  'rooms.rename_system_room',
  'rooms.rename_direct_message',
  'rooms.seat_agents',
  'rooms.write_roster',
  'rooms.see_as_operator',
  'rooms.export_whole_room',
  'rooms.see_error_detail',
] as const satisfies readonly NamedActionName[];

/** The act-tier names: a route reaches them only through a write. */
const G8B_WRITES: ReadonlySet<NamedActionName> = new Set([
  'rooms.rename_system_room',
  'rooms.rename_direct_message',
  'rooms.seat_agents',
  'rooms.write_roster',
]);
const AT = '2026-11-01T00:00:00.000Z';
/** The gate's name for the capability door, as G8a asks it: every G8b action keeps the ladder. */
const GATE_NAME = 'rooms.see_every_room';
const HELPER = { agentPath: '/made-up/agents/helper', displayName: 'Helper' } as const;

/** The ladder's refusal as its code and words, or the answer. */
function refusing<T>(ask: () => T): T | Refusal {
  try {
    return ask();
  } catch (err) {
    if (!(err instanceof RoomError)) throw err;
    return { refuse: err.code, words: err.message };
  }
}

/** Allowed, or the room's refusal. */
function gate(ask: () => unknown): G8bGate {
  const answer = refusing(ask);
  return answer !== null && typeof answer === 'object' && 'refuse' in answer
    ? (answer as Refusal)
    : 'allow';
}

/** A capability context as the registry hands it on: the caller's facts, the gate's member. */
function capabilityDoorContext(cell: ParityCell) {
  const context = capabilityContextOf(cell, 'GET');
  const space = spaceInCall() as SpaceInCall;
  if (!memberGateRuns()) return { ...context, space }; // no member on an agent computer
  const asked = memberGate(
    namedRouteAction(GATE_NAME),
    {},
    capabilityCaller(context),
    space,
    () => {}
  );
  return asked.allowed ? { ...context, member: asked.member, space } : { ...context, space };
}

/**
 * A cell's posture and its caller at a door, in fresh rooms: `team` (#team, a system room),
 * `dm` (a direct message), `joined` (a channel) and `late` (a channel the caller joined after
 * one entry), the caller a member of each; and an agent, Helper, in none.
 */
export function enterG8b(world: ParityWorld, cell: ParityCell, door: G8bDoor) {
  enterPosture(world, cell);
  const { service, store, authors } = createRoomSubsystem({ db: createTestDb() });
  setRoomService(service);
  // Each cell's viewer through its own door's maker (Security S-5).
  const { author, viewer } =
    door === 'route'
      ? (() => {
          const made = resolveCallerViewer(requestFactsOf(cell, 'GET'), 'read', 'room-route');
          return { author: made.author, viewer: made.viewer() };
        })()
      : callerViewer(service, capabilityDoorContext(cell), 'read');
  const room = (id: string, extra: { kind?: 'channel' | 'dm'; wellKnown?: string } = {}) =>
    store.createRoom(
      {
        id,
        kind: extra.kind ?? 'channel',
        slug: extra.kind === 'dm' ? null : id,
        title: id,
        topic: null,
        createdAt: AT,
        ...(extra.wellKnown ? { wellKnown: extra.wellKnown } : {}),
      },
      [{ authorId: author.id, responseMode: 'mention-only', joinedAt: AT }]
    );
  room('team', { wellKnown: 'team' });
  room('dm', { kind: 'dm' });
  room('joined');
  store.createRoom(
    { id: 'late', kind: 'channel', slug: 'late', title: 'late', topic: null, createdAt: AT },
    []
  );
  const system = authors.system().id;
  store.appendEntry({
    roomId: 'late',
    id: 'before-join',
    authorId: system,
    kind: 'post',
    body: { text: 'said before the caller joined' },
    mentions: [],
    sessionId: null,
    cascadeRoot: 'before-join',
    cascadeDepth: 0,
    parentEntryId: null,
    threadRootEntryId: null,
    createdAt: AT,
  });
  store.addMember({
    roomId: 'late',
    authorId: author.id,
    responseMode: 'mention-only',
    joinedAt: AT,
  });
  const helper = authors.resolveAgent(HELPER.agentPath, HELPER.displayName);
  // The five room changes arrive as writes, so the door resolves them at `write`: a route
  // write may refuse a caller its read let through, before any G8b site is asked.
  const writer = refusing(() =>
    door === 'route'
      ? resolveCallerViewer(requestFactsOf(cell, 'POST'), 'write', 'room-route').viewer()
      : callerViewer(service, capabilityDoorContext(cell), 'write').viewer
  );
  return { service, author, viewer, writer, helper };
}

/** A refusal with every owner-only detail in it: the file, the keys, and a command. */
const UNSAFE = () =>
  new RoomRepoConfigUnsafeError('/made-up/rooms/joined/repo/.git/config', ['core.fsmonitor']);

/** Which wording the error-detail site gives the caller, and whether a command came with it. */
function wordingOf(body: { error: string; command?: string }, err: RoomRepoConfigUnsafeError) {
  return [body.error === err.forOwner ? 'fuller' : 'plain', body.command !== undefined] as const;
}

/** The route door's error-detail site (`room-route.ts`), over the caller it resolved. */
async function routeWording(cellAuthor: Parameters<typeof isOwnerCaller>[0]): Promise<G8bWording> {
  const err = UNSAFE();
  const app = new Hono().get('/', (c) => roomErrorResponse(c, err, 'parity', cellAuthor));
  const body = (await (await app.request('/')).json()) as {
    detail: string;
    command?: string;
    extensions?: { command?: string };
  };
  const command = body.command ?? body.extensions?.command;
  return wordingOf({ error: body.detail, ...(command ? { command } : {}) }, err);
}

/** The capability door's error-detail sites (`answering`, `answeringAsync`), as they ask. */
async function capabilityWording(
  cellAuthor: Parameters<typeof isOwnerCaller>[0]
): Promise<readonly [G8bWording, G8bWording]> {
  const err = UNSAFE();
  const refusalOf = async (ask: () => unknown) => {
    try {
      await ask();
    } catch (thrown) {
      if (thrown instanceof CapabilityToolError)
        return thrown.payload as { error: string; command?: string };
      throw thrown;
    }
    throw new Error('The verb did not refuse.');
  };
  const sync = await refusalOf(() =>
    answering(
      () => {
        throw err;
      },
      () => isOwnerCaller(cellAuthor)
    )
  );
  const async = await refusalOf(() =>
    answeringAsync(
      async () => {
        throw err;
      },
      () => isOwnerCaller(cellAuthor)
    )
  );
  return [wordingOf(sync, err), wordingOf(async, err)];
}

/** Today's answer at a door: the ladder's refusal, or what G8b's sites give the caller. */
export async function todayG8b(
  world: ParityWorld,
  cell: ParityCell,
  door: G8bDoor
): Promise<G8bDoorAnswer> {
  const entered = refusing(() => enterG8b(world, cell, door));
  if ('refuse' in entered) return entered;
  const { service, author, viewer, writer, helper } = entered;
  const exported = [...service.exportRoom('late', viewer)][0] as {
    scope: { fromSeq: number; joinFloorApplied: boolean };
  };
  const wording = door === 'route' ? [await routeWording(author)] : await capabilityWording(author);
  /** A room change as the write door hands it on: its refusal, or the site's answer. */
  const change = (ask: (as: typeof viewer) => unknown): G8bGate =>
    'refuse' in writer ? writer : gate(() => ask(writer));
  return {
    renameTeam: change((as) => service.updateRoomFromTool('team', as, { title: 'renamed' })),
    renameDm: change((as) => service.updateRoomFromTool('dm', as, { title: 'renamed' })),
    seedAgent: change((as) =>
      service.createRoom(
        { kind: 'channel', slug: 'seeded', members: [helper.id], agentPaths: [] },
        as
      )
    ),
    addMemberFromTool: change((as) =>
      service.addMemberFromTool('joined', as, { authorId: helper.id })
    ),
    setLead: change((as) => service.setLead('joined', as, null)),
    viewerIsOperator: service.getRoom('joined', viewer)?.viewerIsOperator === true,
    exportScope: exported.scope,
    wording,
  };
}

/** `memberMay` at a door, past the same ladder: the gate's member asked each of G8b's names. */
export function memberG8b(world: ParityWorld, cell: ParityCell, door: G8bDoor) {
  return refusing(() => {
    enterG8b(world, cell, door);
    return G8B_ACTIONS.map((name) => {
      // A route asks at its own method: the four act-tier names ride a write, the rest a read.
      if (door === 'route')
        return routeMemberMay(cell, G8B_WRITES.has(name) ? 'POST' : 'GET', name);
      const space = spaceInCall() as SpaceInCall;
      if (!memberGateRuns()) return memberMay({ space }, name); // no member on an agent computer
      const caller = capabilityCaller(capabilityContextOf(cell, 'GET'));
      const asked = memberGate(namedRouteAction(GATE_NAME), {}, caller, space, () => {});
      if (!asked.allowed) throw new Error(`The member gate refused ${cell.id} on a Mac.`);
      return memberMay({ member: asked.member, space }, name);
    });
  });
}
