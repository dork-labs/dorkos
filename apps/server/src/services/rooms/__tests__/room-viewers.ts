/**
 * A room viewer for a test (spec `member-checks` §8.4), made the way server work makes one for
 * a named author (`authorRoomViewer`): from the author's own facts, so the owner's author gets
 * the Owner member's viewer and anyone else one that is not a member. An id the service's
 * registry does not hold (a stub service) gets a viewer that is not a member, with that id.
 *
 * @module server/services/rooms/__tests__/room-viewers
 */
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { authorRoomViewer, type RoomViewer } from '../../core/member-checks/member-gate.js';
import type { AuthorRecord, AuthorRegistry } from '../author-registry.js';
import type { RoomService } from '../room-service.js';
import { roomAuthorFacts } from '../service/room-author-facts.js';
// A viewer's answers come from the member directory (G8b), so a test that makes one has it wired.
import '../../../__tests__/wire-member-directory.js';

/** The space a test's rooms act in: this computer's private space. */
const SPACE: SpaceInCall = { private: true };

/**
 * The viewer for an author id, read from the service's own registry.
 *
 * @param rooms - The rooms service the test calls (its registry is read; a stub may have none).
 * @param authorId - The author.
 */
export function viewerOf(rooms: Pick<RoomService, 'authorRegistry'>, authorId: string): RoomViewer {
  const registry = rooms.authorRegistry as AuthorRegistry | undefined;
  const author = registry?.getById(authorId);
  const facts = author
    ? roomAuthorFacts(author)
    : { authorId, kind: 'system' as const, account: null };
  return authorRoomViewer(facts, SPACE);
}
/**
 * The viewer for an author row a test already holds (a stubbed route caller, say).
 *
 * @param author - The author.
 */
export function viewerOfAuthor(author: AuthorRecord): RoomViewer {
  return authorRoomViewer(roomAuthorFacts(author), SPACE);
}
/**
 * The viewer for an author id where no registry is at hand to read (a stubbed repo or merge
 * service): not a member, with that id, which is all the rooms read of it in G8a.
 *
 * @param authorId - The author.
 */
export function viewerOfId(authorId: string): RoomViewer {
  return authorRoomViewer({ authorId, kind: 'system', account: null }, SPACE);
}

/** A post-family method's arguments after the room, the viewer and the input. */
type After<T extends unknown[]> = T extends [unknown, unknown, unknown, ...infer R] ? R : never;

/**
 * Post as the input's own author (member checks G8a): the viewer is that author's, as it is at
 * every production caller of the post family today.
 *
 * @param rooms - The rooms service.
 * @param roomId - The room.
 * @param input - The post, with its author.
 * @param rest - The rest of `post`'s arguments.
 */
export function postAs(
  rooms: RoomService,
  roomId: string,
  input: Parameters<RoomService['post']>[2],
  ...rest: After<Parameters<RoomService['post']>>
): ReturnType<RoomService['post']> {
  return rooms.post(roomId, viewerOf(rooms, input.authorId), input, ...rest);
}

/**
 * {@link postAs} for `postFromTool`: an agent's tool post, as that agent.
 *
 * @param rooms - The rooms service.
 * @param roomId - The room.
 * @param input - The post, with its author.
 * @param rest - The rest of `postFromTool`'s arguments.
 */
export function postFromToolAs(
  rooms: RoomService,
  roomId: string,
  input: Parameters<RoomService['postFromTool']>[2],
  ...rest: After<Parameters<RoomService['postFromTool']>>
): ReturnType<RoomService['postFromTool']> {
  return rooms.postFromTool(roomId, viewerOf(rooms, input.authorId), input, ...rest);
}

/**
 * {@link postAs} for `toggleReaction`: a reaction by an author, as that author.
 *
 * @param rooms - The rooms service.
 * @param roomId - The room.
 * @param entryId - The entry.
 * @param authorId - Who reacts.
 * @param rest - The emoji, and whether it goes on.
 */
export function reactAs(
  rooms: RoomService,
  roomId: string,
  entryId: string,
  authorId: string,
  ...rest: After<Parameters<RoomService['toggleReaction']>>
): ReturnType<RoomService['toggleReaction']> {
  return rooms.toggleReaction(roomId, entryId, viewerOf(rooms, authorId), ...rest);
}
