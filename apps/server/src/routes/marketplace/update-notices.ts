/**
 * Marketplace routes: `/update-notices/skip`: a person's choice not to install
 * a security fix the background check found (DOR-3069). Reading the notices is
 * `marketplace.list_update_notices` on the capability mount.
 *
 * @module routes/marketplace/update-notices
 */
import { z } from 'zod';
import { logger } from '../../lib/logger.js';
import { skipSecurityUpdate } from '../../services/marketplace/update-notices/update-notices.js';
import { trustedCaller } from '../../services/core/capabilities/index.js';
import { resolveDecisionAuthority } from '../../services/core/approvals/index.js';
import { readCallerAuthority } from '../../lib/caller-authority.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { honoRequestFacts } from '../../http/request-facts.js';
import type { MarketplaceRouteDeps, MarketplaceRoutes } from '../marketplace.js';
import type { MarketplaceRouteContext } from './context.js';
import { validationFailed } from './shared.js';

/** Body schema for `POST /api/marketplace/update-notices/skip`. */
const SkipBodySchema = z
  .object({
    // Exactly as the card showed it: the installation and the offered version.
    installPath: z.string().min(1),
    version: z.string().min(1),
  })
  .strict();

/**
 * Register the `/update-notices` routes on the marketplace router.
 *
 * @param app - The marketplace routes.
 * @param deps - The router's injected dependencies.
 * @param _ctx - The helpers every route group shares.
 */
export function mountUpdateNoticeRoutes(
  app: MarketplaceRoutes,
  deps: MarketplaceRouteDeps,
  _ctx: MarketplaceRouteContext
): void {
  const { dorkHome } = deps;

  // POST /update-notices/skip -- stop showing a security fix's card until a
  // newer security release is on offer. Skipping a fix is the person's own
  // choice, never an agent's: the same bar as deciding an approval card.
  app.post('/update-notices/skip', async (c) => {
    const authority = readCallerAuthority(honoRequestFacts(c));
    if (!trustedCaller(authority)) {
      if (!resolveDecisionAuthority(authority).allowed) {
        return problem(c, 'operator_only', {
          detail: 'Only you can skip a security fix, not an agent.',
        });
      }
      return problem(c, 'person_only', {
        detail: 'DorkOS requires sign-in. Skip it from the card in the app.',
      });
    }
    const parsed = SkipBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationFailed(c, parsed.error);
    try {
      const outcome = await skipSecurityUpdate(
        { dorkHome },
        parsed.data.installPath,
        parsed.data.version
      );
      if ('refused' in outcome) {
        return problem(c, 'precondition_failed', {
          detail: "That security fix isn't on offer as shown. Check again, then decide.",
        });
      }
      return c.body(null, 204);
    } catch (err) {
      logger.error('[Marketplace] Failed to skip a security fix', err);
      return problem(c, 'internal_error', { detail: "Couldn't skip that fix. Try again." });
    }
  });
}
