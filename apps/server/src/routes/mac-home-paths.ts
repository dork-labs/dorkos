/**
 * The Mac home's two paths, `/relay/link` and `/relay/computer`, refused on
 * every listener but a pipe's own (spec `space-computer-contract` §4.6, step
 * W6; Security's M1): the main listener, the network, the tunnels' ingresses and
 * DorkOS's own https listener all reach this app and its one upgrade router.
 * A far computer reaches them only through its pipe (`services/core/mac-home/`),
 * so here they answer a plain 404 for every method, the same as any path a
 * person's computer does not serve, and never the app's page.
 *
 * @module routes/mac-home-paths
 */
import { Hono } from 'hono';
import { RELAY_MAC_DIAL_PATH, RELAY_MAC_LINK_PATH } from '@dorkos/shared/wire/link';
import type { ApiEnv } from '../http/api-chain.js';
import type { UpgradeRoute } from '../services/core/streams/upgrade-router.js';

/** The two paths, as the app mounts them. */
export const MAC_HOME_PATHS = [RELAY_MAC_LINK_PATH, RELAY_MAC_DIAL_PATH] as const;

/** A plain 404 for every method at one of the two paths. */
export function createMacHomePathsRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.all('/', (c) => c.text('Not Found', 404));
  return router;
}

/** The upgrade route that refuses the two paths with 404 on every listener the router serves. */
export function macHomePathsUpgradeRoute(): UpgradeRoute {
  return {
    name: 'mac-home-paths-elsewhere',
    pattern: /^\/relay\/(link|computer)\/?$/i,
    // Refused before anything is read; nothing here is a credential check.
    credential: 'bearer-of-id',
    authorize: () => ({ ok: false, status: 404, message: 'Not Found', deliver: 'handshake' }),
  };
}
