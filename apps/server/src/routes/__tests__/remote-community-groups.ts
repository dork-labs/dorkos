/**
 * `/api/communities` as the app serves it, for a route test: the space capabilities on the mount,
 * then the hand routes.
 *
 * @module routes/__tests__/remote-community-groups
 */
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { getRoomService } from '../../services/rooms/index.js';
import { spacesDomain } from '../../services/communities/doors/spaces-domain.js';
import { createRemoteCommunitiesRoutes } from '../remote-communities.js';

/** The mount's doors and the hand routes, in the app's order. */
export function remoteCommunityGroups(): MountedGroup[] {
  return [
    capabilityGroup(spacesDomain, {
      roomDeps: {
        // Read per call: a test wires its room service after this.
        get rooms() {
          return getRoomService();
        },
      },
    }),
    { path: '/api/communities', routes: createRemoteCommunitiesRoutes() },
  ];
}
