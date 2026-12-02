/**
 * What the rooms' front door (`RoomService`) says about viewers (member checks G8a, the writes),
 * kept beside it so the facade stays a list of delegations: the argument shapes that carry a
 * viewer, the bridge request whose operator is a viewer, and the one viewer the rooms make for a
 * post they write as its own author.
 *
 * @module services/rooms/service/facade-viewers
 */
import {
  authorRoomViewer,
  type MirrorOwnerRoomViewer,
  type RoomViewer,
} from '../../core/member-checks/member-gate.js';
import type { AuthorRegistry } from '../author-registry.js';
import { roomAuthorFactsById, roomWorkSpace } from './room-author-facts.js';

/** What `reseatOptions` takes: the room, the agent whose seat would move, who asks, and how. */
export type ReseatOptionsArgs = [string, string, RoomViewer, { markedTurn?: boolean }?];

/** What `reseatAgent` takes: the room, the agent whose seat moves, who asks, and how. */
export type ReseatAgentArgs = [
  string,
  string,
  RoomViewer,
  { accountId?: string; markedTurn?: boolean }?,
];

/** The viewer a stop takes: a caller's, or, in a mirror only, a mirror owner's. */
export type StopViewer = RoomViewer | MirrorOwnerRoomViewer;

/** A bridge request without its operator, who is the viewer handed beside it. */
export type Bridged<T> = Omit<T, 'operatorAuthorId'>;

/**
 * A bridge request with its operator: the viewer's author.
 *
 * @param request - The request, which names no operator.
 * @param viewer - The operator's viewer.
 */
export function withOperator<T extends object>(
  request: T,
  viewer: RoomViewer
): T & { operatorAuthorId: string } {
  return { ...request, operatorAuthorId: viewer.authorId };
}

/**
 * The viewer for a post the rooms write as its own author (an agent's reply, a welcome-back
 * line): the named-author maker over that author, so the post's author and its viewer are one.
 *
 * @param registry - The rooms' author registry.
 * @param post - The post, by its author.
 */
export function postAuthorViewer(
  registry: Pick<AuthorRegistry, 'getById'>,
  post: { readonly authorId: string }
): RoomViewer {
  return authorRoomViewer(roomAuthorFactsById(registry, post.authorId), roomWorkSpace());
}
