/**
 * Marketplace route: `/packages/:name/previews`: look at one package, changing nothing.
 * Installing, removing and checking it for an update are capabilities the mount serves
 * (`services/marketplace/doors/`).
 *
 * @module routes/marketplace/package-actions
 */
import { logger } from '../../lib/logger.js';
import { disclosedEffectsOf } from '../../services/marketplace/preview/disclosed-effects.js';
import { packageContentHash } from '../../services/marketplace/lib/content-hash.js';
import type { MarketplaceRouteDeps, MarketplaceRoutes } from '../marketplace.js';
import { readJsonBody } from '@dorkos/http-kit';
import {
  confineProjectPath,
  errorResponse,
  InstallRequestBodySchema,
  validationFailed,
} from './shared.js';

/**
 * Register the `/packages/:name/previews` route on the marketplace router.
 *
 * @param app - The marketplace routes.
 * @param deps - The router's injected dependencies.
 */
export function mountPackageActionRoutes(app: MarketplaceRoutes, deps: MarketplaceRouteDeps): void {
  const { installer } = deps;

  // POST /packages/:name/previews -- build a PermissionPreview without installing
  app.post('/packages/:name/previews', async (c) => {
    const name = c.req.param('name');
    const parsed = InstallRequestBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationFailed(c, parsed.error);

    try {
      // The same confinement installing and removing a package apply, and the
      // one this route most needs: a preview is NOT tier-gated, and it READS. `PermissionPreviewBuilder` joins
      // `projectPath` into an install root and the conflict detector walks it,
      // so an unbounded preview answers "does this directory exist, and what is
      // in it" for any absolute path on the machine, with no approval card in
      // the way.
      const confined = await confineProjectPath(c, parsed.data.projectPath);
      if (confined.refused) return confined.refused;
      const { preview, manifest, packagePath } = await installer.preview({
        name,
        ...parsed.data,
        ...(confined.projectPath !== undefined && { projectPath: confined.projectPath }),
      });
      // `disclosed` is what an install is held to and `contentHash` the files
      // it binds: the caller shows them and sends them back as
      // `approvedDisclosure` and `approvedContentHash` (DOR-2306).
      return c.json({
        preview,
        manifest,
        packagePath,
        disclosed: disclosedEffectsOf(preview),
        contentHash: await packageContentHash(packagePath),
      });
    } catch (err) {
      logger.error(`[Marketplace] Failed to preview package ${name}`, err);
      return errorResponse(c, err);
    }
  });
}
