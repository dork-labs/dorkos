/**
 * The person check in front of every path under `/api/session-locations` that no route serves.
 * Saving a folder, reading it back and starting a chat are capabilities on the mount
 * (`services/core/runtime-doors/session-locations/`, DOR-4978), which ask the same check first.
 *
 * @module routes/session-locations
 */
import { Hono } from 'hono';
import { sendProblem } from '@dorkos/http-kit';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { assessSessionLocationPerson } from './session-person-birth.js';

/**
 * Build the group's person check.
 *
 * @returns The check, which serves no route of its own.
 */
export function createSessionLocationsRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.use('*', async (c, next) => {
    const refusal = assessSessionLocationPerson(honoRequestFacts(c));
    if (refusal) return sendProblem(c, refusal.body);
    await next();
  });
  return router;
}
