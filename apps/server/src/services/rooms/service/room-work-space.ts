/**
 * The space server work in the rooms acts in, for a room viewer maker (spec `member-checks`
 * §8.4). A file of its own, so a maker's caller does not load the capability answers, which
 * read the rooms' half of the capability bag and so need the whole rooms capability set
 * beside them; the space server's check loads some of these callers without it.
 *
 * It is also the rooms service's one value import of the capabilities barrel: the answers take
 * the tool error from here, so moving the space out added no import to the services boundary.
 *
 * @module server/services/rooms/service/room-work-space
 */
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { CapabilityToolError, spaceInCall } from '../../core/capabilities/index.js';

export { CapabilityToolError };

/**
 * The space server work in the rooms acts in: the one builder's (`spaceInCall`), which on a Mac
 * is always this computer's private space.
 *
 * @throws {Error} When the builder resolves no space, which it never does today.
 */
export function roomWorkSpace(): SpaceInCall {
  const space = spaceInCall();
  if (!space) throw new Error('The rooms have no space to act in.');
  return space;
}
