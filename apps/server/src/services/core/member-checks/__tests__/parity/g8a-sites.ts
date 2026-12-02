/**
 * G8a's sites asked for one cell (spec `member-checks` V12, V27): the caller resolved at a door as
 * today, handed the four rooms in fresh real rooms, and asked through the real visibility,
 * directory and search before the mirrors and after; or, past the same ladder, `memberMay` with
 * the member that door's gate hands on.
 */
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { createTestDb } from '@dorkos/test-utils/db';
import { resolveCaller } from '../../../../../routes/room-caller.js';
import { callerAuthor } from '../../../../rooms/service/room-caller-author.js';
import type { RoomVisibility } from '../../../../rooms/service/room-visibility.js';
import { createRoomSubsystem, RoomError, setRoomService } from '../../../../rooms/index.js';
import { memberGateRuns } from '../../../agent-computer/hub-owned.js';
import { spaceInCall } from '../../../capabilities/index.js';
import { capabilityCaller, memberGate, memberMay, namedRouteAction } from '../../member-gate.js';
import { capabilityContextOf, requestFactsOf, type ParityCell } from './caller-matrix.js';
import type { Refusal } from './g7-answers.js';
import { routeMemberMay } from './g7-sites.js';
import type { Door } from './g8a-answers.js';
import { enterPosture, type ParityWorld } from './posture.js';
import { viewerOf } from '../../../../rooms/__tests__/room-viewers.js';

/** The door: a route reading (`resolveCaller`), or a capability (`callerAuthor`). */
export type G8aDoor = 'route' | 'capability';
/** The four rooms, in the literal's order. */
export const G8A_ROOMS = ['joined', 'other', 'mirror-open', 'mirror-shut'];
const MIRRORS: Readonly<Record<string, boolean>> = { 'mirror-open': true, 'mirror-shut': false };
const AT = '2026-11-01T00:00:00.000Z';
const NAME = 'rooms.see_every_room';

/** The ladder's refusal as its code and words, or the answer. */
function refusing<T>(ask: () => T): T | Refusal {
  try {
    return ask();
  } catch (err) {
    if (!(err instanceof RoomError)) throw err;
    return { refuse: err.code, words: err.message };
  }
}

/** A cell's posture over rooms `joined` (the caller in it) and `other`; `mirror` adds the two. */
export function enterG8a(world: ParityWorld, cell: ParityCell, door: G8aDoor) {
  enterPosture(world, cell);
  let on = false;
  const canRead = (id: string) => (on ? (MIRRORS[id] ?? null) : null);
  const mirrorAccess = { canRead, hasMirrors: () => on, isRevokedMirrorOf: () => false };
  const { service, store } = createRoomSubsystem({ db: createTestDb(), mirrorAccess });
  setRoomService(service);
  const author =
    door === 'route'
      ? resolveCaller(requestFactsOf(cell, 'GET'), 'read', 'room-route')
      : callerAuthor(service, capabilityContextOf(cell, 'GET'));
  const room = (id: string, members: string[]) =>
    store.createRoom(
      { id, kind: 'channel', slug: id, title: id, topic: null, createdAt: AT },
      members.map((authorId) => ({ authorId, responseMode: 'mention-only', joinedAt: AT }))
    );
  room('joined', [author.id]);
  room('other', []);
  const mirror = () => {
    ['mirror-open', 'mirror-shut'].forEach((id) => room(id, [author.id]));
    on = true;
  };
  return { service, author, mirror };
}

/** Today's answer at a door: the ladder's refusal, or what G8a's sites give the caller. */
export function todayG8a(world: ParityWorld, cell: ParityCell, door: G8aDoor): Door {
  return refusing(() => {
    const { service, author, mirror } = enterG8a(world, cell, door);
    const { visibility } = (service as unknown as { parts: { visibility: RoomVisibility } }).parts;
    const ids = () => service.listRooms(viewerOf(service, author.id)).map((room) => room.id);
    const listed = () => G8A_ROOMS.map((id) => ids().includes(id));
    const scope = () => {
      const asked = service.searchScope(viewerOf(service, author.id));
      return asked === 'all' ? asked : Object.fromEntries(asked);
    };
    const before = [listed(), scope()] as const;
    mirror();
    return [
      visibility.seesEveryRoom(author.id),
      G8A_ROOMS.map((id) => visibility.canSee(id, author.id)),
      G8A_ROOMS.map((id) => visibility.canList(id, author.id)),
      [before[0], listed()],
      [before[1], scope()],
    ];
  });
}

/** `memberMay` at a door, past the same ladder: the gate's member asked `rooms.see_every_room`. */
export function memberG8a(world: ParityWorld, cell: ParityCell, door: G8aDoor) {
  return refusing(() => {
    enterG8a(world, cell, door);
    if (door === 'route') return routeMemberMay(cell, 'GET', NAME);
    const space = spaceInCall() as SpaceInCall;
    if (!memberGateRuns()) return memberMay({ space }, NAME); // no member on an agent computer
    const caller = capabilityCaller(capabilityContextOf(cell, 'GET'));
    const gate = memberGate(namedRouteAction(NAME), {}, caller, space, () => {});
    if (!gate.allowed) throw new Error(`The member gate refused ${cell.id} on a Mac.`);
    return memberMay({ member: gate.member, space }, NAME);
  });
}
