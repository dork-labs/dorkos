/**
 * The document channel's HTTP composition as boot builds it, with the room
 * routes' own caller check and the server's one caller order (`startup/steps/connector-events-approvals.ts`).
 */
import { resolveCaller } from '../../../../routes/room-caller.js';
import { identifyCaller } from '../../../core/capabilities/context/caller.js';
import { createDocChannelHttpComposition } from '../http-composition.js';
import { roomAuthorFacts, roomWorkSpace } from '../../../rooms/service/room-author-facts.js';

/** Everything the composition takes but what boot passes in itself. */
type ComposeDeps = Omit<
  Parameters<typeof createDocChannelHttpComposition>[0],
  'resolveRoomCaller' | 'roomViewerFacts' | 'identifyCaller'
>;

/**
 * Compose the document channel's HTTP side for a test.
 *
 * @param deps - The services it composes over.
 */
export function composeDocChannelHttp(deps: ComposeDeps) {
  const roomViewerFacts = { authorFacts: roomAuthorFacts, workSpace: roomWorkSpace };
  return createDocChannelHttpComposition({
    ...deps,
    resolveRoomCaller: (caller, access) => resolveCaller(caller, access, 'doc-channel'),
    roomViewerFacts,
    identifyCaller,
  });
}
