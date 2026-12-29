/**
 * Local, owner-scoped connection endpoints. Browser responses contain only
 * descriptors and approval URLs; all pairing proof and bearer material stays
 * inside the local server's encrypted store.
 *
 * @module routes/community-connections
 */
import { Hono, type Context } from 'hono';
import { CommunityRefSchema, type CommunityRef } from '@dorkos/shared/community-adapter';
import {
  CommunityConnectionStartRequestSchema,
  CommunityConnectionStartResponseSchema,
  CommunityConnectionListResponseSchema,
  CommunityConnectionStatusResponseSchema,
  CommunityConnectionPollResponseSchema,
  CommunityDisconnectImpactSchema,
  CommunityDisconnectResponseSchema,
} from '@dorkos/shared/community-connections';
import {
  CommunityNavigationMoveRequestSchema,
  CommunityNavigationRememberRequestSchema,
  CommunityNavigationResolveResponseSchema,
  CommunityNavigationRememberInstallationRequestSchema,
  CommunityNavigationStateSchema,
} from '@dorkos/shared/community-navigation';
import type { ApiEnv } from '../http/api-chain.js';
import { readJsonBody, validationProblem } from '@dorkos/http-kit';
import { configManager } from '../services/core/config-manager.js';
import { RemoteCommunityPairingService } from '../services/communities/remote/pairing-service.js';
import { PinnedHttpError } from '../services/communities/remote/pinned-origin.js';
import {
  connectionFailure as failure,
  connectionNotFound as notFound,
  resolveCommunityOwner,
} from './community-problems.js';
import {
  getRemoteCommunityAdapter,
  getRemotePairingService,
} from '../services/communities/remote/state.js';
import { ConnectionDirectory } from '../services/communities/doors/connection-directory.js';
import { CommunityNavigationPreferenceService } from '../services/communities/community-navigation-preferences.js';
import { CommunityAttentionCache } from '../services/communities/remote/community-attention-cache.js';
import { CommunityOwnerNoticeCache } from '../services/communities/remote/community-owner-notice-cache.js';
import {
  CommunityOwnerNoticeAnnouncer,
  getOwnerNoticeAnnouncer,
} from '../services/notifications/emitters/community-owner-replacement.js';
import { resolveDorkHome } from '../lib/dork-home.js';
import { officialOnlyOrigin, spaceReachable } from '../middleware/spaces-enabled.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { getSpaceSettingsCache } from '../services/communities/remote/settings/index.js';

/** Build the production routes, or inject an isolated service in HTTP tests. */
export function createCommunityConnectionsRoutes(
  connectionService: RemoteCommunityPairingService = getRemotePairingService(),
  navigationService: CommunityNavigationPreferenceService = new CommunityNavigationPreferenceService(
    configManager,
    connectionService,
    async (owner, ref, roomId) => {
      try {
        return (await getRemoteCommunityAdapter(ref, owner).getRoom(roomId)) !== null;
      } catch (error) {
        // A valid grant can still lack access to one private channel. Treat that
        // exactly like a removed remembered room, without revealing which case.
        if (error instanceof PinnedHttpError && error.status === 403) return false;
        throw error;
      }
    }
  ),
  attentionCache: CommunityAttentionCache = new CommunityAttentionCache(),
  ownerNoticeCache: CommunityOwnerNoticeCache = new CommunityOwnerNoticeCache(),
  announcer: CommunityOwnerNoticeAnnouncer = getOwnerNoticeAnnouncer(resolveDorkHome())
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const directory = new ConnectionDirectory({
    connections: connectionService,
    spaceOf: getRemoteCommunityAdapter,
    attention: attentionCache,
    ownerNotice: ownerNoticeCache,
    announcer,
    forgetSettings: (owner, ref) => getSpaceSettingsCache().forget(owner, ref),
  });
  router.get('/', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    try {
      // With spaces off the gate let this list through for the official space alone, so the
      // official row is the only one it carries (spec `official-community-space` D5).
      const connections = await directory.list(owner, officialOnlyOrigin(c) !== null);
      return c.json(CommunityConnectionListResponseSchema.parse({ connections }));
    } catch (error) {
      return failure(c, error);
    }
  });
  router.post('/', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    const parsed = CommunityConnectionStartRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'Enter a valid space address and install name.',
      });
    }
    const { url, installName } = parsed.data;
    // A connection lets the space reach this install, so it waits for the owner (DOR-4355).
    return runFrontDoorWrite(c, {
      kind: 'community.connect',
      target: url,
      input: { url, installName },
      reason: `Connect this DorkOS to the space at ${new URL(url).host}.`,
      subject: 'which spaces this DorkOS is connected to',
      run: async () => {
        try {
          return c.json(
            CommunityConnectionStartResponseSchema.parse(
              await connectionService.start(owner, url, installName)
            ),
            201
          );
        } catch (error) {
          return failure(c, error);
        }
      },
    });
  });
  router.get('/navigation', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    try {
      const state = await navigationService.get(owner);
      // With spaces off this answers for the official space alone, so the saved order and
      // destinations name no other space (spec `official-community-space` D5).
      const reachable = (ref: string) => spaceReachable(ref as CommunityRef);
      return c.json(
        CommunityNavigationStateSchema.parse(
          officialOnlyOrigin(c) !== null
            ? {
                ...state,
                order: state.order.filter(reachable),
                destinations: state.destinations.filter((item) => reachable(item.ref)),
              }
            : state
        )
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  router.post('/navigation/move', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    const parsed = CommunityNavigationMoveRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'Choose a connected space and move direction.',
      });
    }
    try {
      return c.json(
        CommunityNavigationStateSchema.parse(
          await navigationService.move(owner, parsed.data.ref, parsed.data.direction)
        )
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  router.put('/navigation/installation', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    const parsed = CommunityNavigationRememberInstallationRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return validationProblem(c, parsed.error, {
        detail: 'Choose a valid local installation destination.',
      });
    }
    try {
      return c.json(
        CommunityNavigationStateSchema.parse(
          await navigationService.rememberInstallation(owner, parsed.data.destination)
        )
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  router.put('/navigation/destination', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    const parsed = CommunityNavigationRememberRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success)
      return validationProblem(c, parsed.error, { detail: 'Choose a valid space to open.' });
    try {
      return c.json(
        CommunityNavigationStateSchema.parse(await navigationService.remember(owner, parsed.data))
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  router.get('/navigation/:ref/destination', async (c) => {
    const owner = resolveCommunityOwner(c);
    if (typeof owner !== 'string') return owner;
    const ref = CommunityRefSchema.safeParse(c.req.param('ref'));
    if (!ref.success) return notFound(c);
    try {
      return c.json(
        CommunityNavigationResolveResponseSchema.parse({
          destination: await navigationService.resolve(owner, ref.data),
        })
      );
    } catch (error) {
      return failure(c, error);
    }
  });
  /**
   * The routes about one connection, `/:ref…`: the owner first, then a ref that is not path-safe
   * answers as one that names no connection, then the route.
   */
  const forConnection =
    (run: (c: Context<ApiEnv>, owner: string, ref: CommunityRef) => Promise<Response>) =>
    async (c: Context<ApiEnv>): Promise<Response> => {
      const owner = resolveCommunityOwner(c);
      if (typeof owner !== 'string') return owner;
      const ref = CommunityRefSchema.safeParse(c.req.param('ref'));
      if (!ref.success) return notFound(c);
      return run(c, owner, ref.data);
    };
  router.get(
    '/:ref',
    forConnection(async (c, owner, ref) => {
      try {
        return c.json(
          CommunityConnectionStatusResponseSchema.parse({
            connection: await directory.status(ref, owner),
          })
        );
      } catch (error) {
        return failure(c, error);
      }
    })
  );
  router.post(
    '/:ref/poll',
    forConnection(async (c, owner, ref) => {
      try {
        return c.json(
          CommunityConnectionPollResponseSchema.parse(await connectionService.poll(ref, owner))
        );
      } catch (error) {
        return failure(c, error);
      }
    })
  );
  router.post(
    '/:ref/cancel',
    forConnection(async (c, owner, ref) => {
      try {
        await connectionService.cancel(ref, owner);
        return c.body(null, 204);
      } catch (error) {
        return failure(c, error);
      }
    })
  );
  // What Disconnect would remove, read from this install's own records so the confirmation can
  // name the agents even while the Community cannot be reached.
  router.get(
    '/:ref/disconnect-impact',
    forConnection(async (c, owner, ref) => {
      try {
        return c.json(
          CommunityDisconnectImpactSchema.parse(
            await connectionService.disconnectImpact(ref, owner)
          )
        );
      } catch (error) {
        return failure(c, error);
      }
    })
  );
  router.delete(
    '/:ref',
    forConnection(async (c, owner, ref) => {
      try {
        return c.json(
          CommunityDisconnectResponseSchema.parse(await directory.disconnect(ref, owner))
        );
      } catch (error) {
        return failure(c, error);
      }
    })
  );
  return router;
}
