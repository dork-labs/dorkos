/**
 * `/api/community-connections` as the app serves it, for a route test: the connection capabilities
 * on the mount, over the services a test gives.
 *
 * @module routes/__tests__/community-connection-groups
 */
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { spaceConnectionsDomain } from '../../services/communities/doors/space-connection-capabilities.js';
import {
  spaceConnectionDeps,
  type SpaceConnectionParts,
} from '../../startup/steps/capability-wiring/doors/space-connections.js';

/**
 * The mount's doors for the space connections.
 *
 * @param parts - What the connection capabilities work with.
 */
export function communityConnectionGroups(parts: SpaceConnectionParts): MountedGroup[] {
  return [capabilityGroup(spaceConnectionsDomain, spaceConnectionDeps(parts))];
}
