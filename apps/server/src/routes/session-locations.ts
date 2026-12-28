/**
 * The person check in front of every path under `/api/session-locations`, served or not, and the
 * one route still written by hand: reading a saved folder back. Saving a folder and starting a
 * chat are capabilities on the mount (`services/core/runtime-doors/session-locations/`,
 * DOR-4978), which ask the same check first.
 *
 * The read stays here because the check answers by the arriving request's method, and a call by
 * id is always a POST, so the two doors of a moved read could answer differently.
 *
 * @module routes/session-locations
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { problem, sendProblem } from '@dorkos/http-kit';
import { BoundaryError, validateBoundaryOrDorkHome } from '../lib/boundary.js';
import type { ApiEnv } from '../http/api-chain.js';
import { boundaryProblem } from '../http/problems/boundary-refusal.js';
import { honoRequestFacts } from '../http/request-facts.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import { assessSessionLocationPerson, sessionLocationOwnerId } from './session-person-birth.js';

const idSchema = z.uuid();
/** A saved folder this caller does not have. */
const locationMissing = (c: Context<ApiEnv>) =>
  problem(c, 'not_found', { detail: 'Chat folder not found.' });

/**
 * Build the group's person check and the saved folder read.
 *
 * @param store - The saved folders, bound to the installation database.
 * @returns The routes protected by the existing location person bar.
 */
export function createSessionLocationsRoutes(
  store: Pick<SessionLocationStore, 'owned'>
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  // Every path under the mount, routed or not, as the Express `router.use` ran.
  router.use('*', async (c, next) => {
    const refusal = assessSessionLocationPerson(honoRequestFacts(c));
    if (refusal) return sendProblem(c, refusal.body);
    await next();
  });
  router.get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) return locationMissing(c);
    const ownerId = sessionLocationOwnerId(honoRequestFacts(c));
    const location = store.owned(id, ownerId);
    if (!location) return locationMissing(c);
    try {
      // Revalidate on every read: boundary changes and symlink retargets cannot widen access.
      const cwd = await validateBoundaryOrDorkHome(location.cwd);
      return c.json({ cwd });
    } catch (error) {
      if (error instanceof BoundaryError) return boundaryProblem(c, error);
      throw error;
    }
  });
  return router;
}
