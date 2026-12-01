/**
 * The profile doors (`services/identity/doors/profile-capabilities.ts`) for a
 * test that is about what a write does, not about who the mount resolves:
 * each call runs through the real registry with a room author pass minted for
 * the author the test names, the way the HTTP dispatcher mints one from
 * `resolveCaller`. Who that author is for each caller is
 * `room-author-doors.test.ts`'s subject.
 *
 * @module routes/__tests__/profile-doors-fixture
 */
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  mintRoomAuthorPass,
  type RoomAuthor,
} from '../../services/core/capabilities/context/room-author.js';
import { profileDoorDomain } from '../../services/identity/doors/profile-capabilities.js';
import { profileDoorDeps } from '../profile.js';

/** One profile door call, as the given author. */
export type ProfileDoorCall = (id: string, input: object, author: RoomAuthor) => Promise<unknown>;

/**
 * The profile doors over these seams, built as boot builds them.
 *
 * @param deps - The profile's writers and photo store.
 */
export function profileDoors(deps: Parameters<typeof profileDoorDeps>[0]): ProfileDoorCall {
  const registry = composeRegistry([profileDoorDomain], {
    logger: noopLogger,
    profileDoorDeps: profileDoorDeps(deps),
  });
  return (id, input, author) =>
    registry.invoke(id, input, { roomAuthorPass: mintRoomAuthorPass(() => author) });
}
