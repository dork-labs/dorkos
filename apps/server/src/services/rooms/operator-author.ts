/**
 * Who "the person at the keyboard" is, in one place (DOR-691).
 *
 * Five surfaces resolved this independently and identically — the room routes'
 * `resolveCaller` in its last branch, the MCP capability layer's `callerAuthor`
 * in its last branch, the local community's viewer, the server's own boot
 * wiring, and the test-control route. Keeping one shared rule prevents caller
 * identity from drifting across room and search paths.
 *
 * @module server/services/rooms/operator-author
 */
import { readOwnerAccount } from '../core/auth/index.js';
import type { AuthorRegistry, AuthorRecord } from './author-registry.js';
import { authorRoomViewer, type RoomViewer } from '../core/member-checks/member-gate.js';
import { roomAuthorFacts } from './service/room-author-facts.js';
import { roomWorkSpace } from './service/room-work-space.js';

/**
 * The author row the person operating this install acts as.
 *
 * **`bindOwner` rather than a plain lookup**, which is what rebinds the unbound
 * `'local'` sentinel onto their account the first time they ask for anything —
 * so an install that gains a login does not strand the rooms, memberships and
 * read cursors that were already there. An install with no owner yet resolves to
 * the `'local'` author, which is the same row `bindOwner` will later adopt.
 *
 * **It answers who, never whether.** It does not ask if login is on, and it does
 * not decide that this caller IS the operator — every caller has already settled
 * that for itself before reaching here (a request by exhausting its identity
 * branches). Calling
 * it is the claim; this function only spells the answer.
 *
 * @param registry - The author registry to resolve through.
 * @returns The operator's author record.
 */
export function resolveOperatorAuthor(registry: AuthorRegistry): AuthorRecord {
  const owner = readOwnerAccount();
  return owner ? registry.bindOwner(owner.id) : registry.localHuman();
}

/**
 * The operator's room viewer, for server work that reads the rooms as the owner today (spec
 * `member-checks` §8.4): the named-author maker over the operator's author, so it never
 * throws. It is the Owner member's viewer whenever the operator is the Owner member.
 *
 * @param registry - The rooms' author registry.
 */
export function operatorRoomViewer(registry: AuthorRegistry): RoomViewer {
  // G8a PR 4: moves to services/rooms/service/owner-room-viewer-or-wait.ts with the writes.
  return authorRoomViewer(roomAuthorFacts(resolveOperatorAuthor(registry)), roomWorkSpace());
}
