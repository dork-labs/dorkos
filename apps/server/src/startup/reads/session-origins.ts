/**
 * Where each chat came from: the overlays the session routes and the global
 * session-list stream both carry.
 *
 * Moved out of `core-routes.ts` unchanged, to keep that file under the
 * 500-line limit; it runs at the same point in `start()`.
 *
 * @module startup/reads/session-origins
 */
import type { SessionOriginResolvers } from '../../services/session/index.js';
import { getSessionStartedByStore } from '../../services/conversations/chat-origin/session-started-by-store.js';
import { getSessionTouchStore } from '../../services/conversations/chat-origin/session-touch-store.js';
import { fenceRoomOrigins } from '../../services/rooms/agent-facing-room-name.js';
import { getBridgeStore } from '../../services/rooms/index.js';
import type { ServerRefs } from '../server-refs.js';
import type { MountCoreRoutesInput } from '../steps/core-routes.js';

/**
 * Build the overlays.
 *
 * @param refs - The server's live references.
 * @param roomStore - The rooms, for a chat that is a room's turn.
 */
export function sessionOriginResolvers(
  refs: ServerRefs,
  roomStore: MountCoreRoutesInput['roomStore']
): SessionOriginResolvers {
  // Session-origin overlays (session-origin-legibility, team-room-home §D2.3):
  // two narrow batched lookups, mirroring the meshCore/relayCore pattern. Each
  // is its own read rather than a widening of any bag: a session list asks one
  // question of the rooms domain ("is this id a room's turn?") and one of Tasks
  // ("is this id a scheduled run?"), and answering them must not drag either
  // store into the session router's imports. A Tasks-disabled install leaves
  // the second unset, which both overlays treat as a safe no-op.
  //
  // Wired to the session routes (`deps.sessions`) AND to the global session-list
  // stream below, because both produce client-visible session rows and a room
  // turn must read the same way whichever one a client heard it from (DOR-1141).
  const origins: SessionOriginResolvers = {};
  if (refs.taskStore) {
    origins.resolveTaskOrigins = (sessionIds: string[]) =>
      refs.taskStore!.resolveTaskOrigins(sessionIds);
  }
  // A bridged group nobody renamed is labelled as every agent surface names it (DOR-4453).
  origins.resolveRoomOrigins = (sessionIds: string[]) =>
    fenceRoomOrigins(roomStore.resolveRoomOrigins(sessionIds), roomStore, getBridgeStore());
  // Who started a chat (spec `flow-multiproject` §7.7): the third overlay, a
  // batched read of `session_started_by`, and the extension names its first
  // line says.
  origins.resolveStartedBy = (sessionIds: string[]) =>
    getSessionStartedByStore()?.getMany(sessionIds) ?? new Map();
  origins.extensionNameOf = (extensionId: string) =>
    refs.extensionManager?.get(extensionId)?.manifest.name ?? extensionId;
  // What you did in each chat (spec `your-activity-first` D5), set before the broadcaster takes
  // its resolvers, so the live stream carries it exactly as the routes do.
  origins.resolveTouches = (sessionIds: string[]) =>
    getSessionTouchStore()?.resolve(sessionIds) ?? new Map();
  return origins;
}
