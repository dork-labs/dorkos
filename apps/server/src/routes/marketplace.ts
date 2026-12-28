/**
 * The marketplace route that stays by hand: a package's install preview, under
 * `/api/marketplace/*`. It only looks. The rest are capabilities the mount serves
 * (`services/marketplace/doors/`, DOR-4978).
 *
 * The routes are built by a factory that injects their dependencies, so a test can serve them
 * behind the `/api` chain without touching the real filesystem. They are served from the Hono
 * `/api` app (`http/hono-api.ts`), and only when the marketplace started
 * (`startup/marketplace.ts`).
 *
 * @module routes/marketplace
 */
import { Hono } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import type { InstallerLike } from '../services/marketplace/installer/marketplace-installer.js';
import { mountPackageActionRoutes } from './marketplace/package-actions.js';

/** Dependencies injected into {@link createMarketplaceRoutes}. */
export interface MarketplaceRouteDeps {
  /** Installer orchestrator, for previews. */
  installer: InstallerLike;
}

export type { AggregatedPackage } from '@dorkos/shared/marketplace-schemas';

/** The marketplace routes, which each route group registers its paths on. */
export type MarketplaceRoutes = Hono<ApiEnv>;

/**
 * Create the marketplace routes that stay by hand, under the caller-chosen mount point (typically
 * `/api/marketplace`):
 *
 * - `POST /packages/:name/previews`: build a permission preview without installing
 *
 * @param deps - Injected dependencies (the installer).
 */
export function createMarketplaceRoutes(deps: MarketplaceRouteDeps): MarketplaceRoutes {
  const app: MarketplaceRoutes = new Hono<ApiEnv>();
  mountPackageActionRoutes(app, deps);
  return app;
}
