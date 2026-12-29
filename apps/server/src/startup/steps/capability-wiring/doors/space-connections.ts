/**
 * What the space connection capabilities work with (`services/communities/doors/`, DOR-4978): the
 * stored connections, the listing with its caches, and the owner's saved order and last places.
 *
 * @module startup/steps/capability-wiring/doors/space-connections
 */
import type { CommunityRef } from '@dorkos/shared/community-adapter';

import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { CommunityNavigationPreferenceService } from '../../../../services/communities/community-navigation-preferences.js';
import {
  ConnectionDirectory,
  type ConnectionDirectoryDeps,
} from '../../../../services/communities/doors/connection-directory.js';
import type { SpaceConnections } from '../../../../services/communities/doors/space-connections.js';
import { CommunityAttentionCache } from '../../../../services/communities/remote/community-attention-cache.js';
import { CommunityOwnerNoticeCache } from '../../../../services/communities/remote/community-owner-notice-cache.js';
import type { RemoteCommunityPairingService } from '../../../../services/communities/remote/pairing-service.js';
import { PinnedHttpError } from '../../../../services/communities/remote/pinned-origin.js';
import { getSpaceSettingsCache } from '../../../../services/communities/remote/settings/index.js';
import {
  getRemoteCommunityAdapter,
  getRemotePairingService,
} from '../../../../services/communities/remote/state.js';
import { configManager } from '../../../../services/core/config-manager.js';
import { getOwnerNoticeAnnouncer } from '../../../../services/notifications/emitters/community-owner-replacement.js';

/** The parts a caller may give instead of the app's own. */
export type SpaceConnectionParts = Partial<
  Pick<SpaceConnections, 'navigation'> &
    Pick<ConnectionDirectoryDeps, 'attention' | 'ownerNotice' | 'announcer'>
> & { connections?: RemoteCommunityPairingService };

/** Build the space connections, each part given or the app's own. */
function createSpaceConnections(parts: SpaceConnectionParts): SpaceConnections {
  const connections = parts.connections ?? getRemotePairingService();
  return {
    connections,
    directory: new ConnectionDirectory({
      connections,
      spaceOf: getRemoteCommunityAdapter,
      attention: parts.attention ?? new CommunityAttentionCache(),
      ownerNotice: parts.ownerNotice ?? new CommunityOwnerNoticeCache(),
      announcer: parts.announcer ?? getOwnerNoticeAnnouncer(resolveDorkHome()),
      forgetSettings: (owner, ref) => getSpaceSettingsCache().forget(owner, ref),
    }),
    navigation:
      parts.navigation ??
      new CommunityNavigationPreferenceService(configManager, connections, canReadRoom),
  };
}

/** Whether the owner can still read a room they last had open in a space. */
async function canReadRoom(owner: string, ref: CommunityRef, roomId: string): Promise<boolean> {
  try {
    return (await getRemoteCommunityAdapter(ref, owner).getRoom(roomId)) !== null;
  } catch (error) {
    // A valid grant can still lack access to one private channel. Treat that
    // exactly like a removed remembered room, without revealing which case.
    if (error instanceof PinnedHttpError && error.status === 403) return false;
    throw error;
  }
}

/**
 * The app's own space connections, built on first use: their caches live as long as the server.
 *
 * @param parts - The parts to use instead of the app's.
 */
export function spaceConnectionDeps(parts: SpaceConnectionParts = {}): {
  spaceConnections: () => SpaceConnections;
} {
  let live: SpaceConnections | undefined;
  return { spaceConnections: () => (live ??= createSpaceConnections(parts)) };
}
