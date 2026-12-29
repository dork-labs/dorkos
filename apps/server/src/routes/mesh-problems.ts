/**
 * The problem document the hand-served Mesh route (`routes/mesh.ts`) answers with (DOR-4979). The
 * doors the capability mount serves refuse through `services/mesh/doors/mesh-refusals.ts`.
 *
 * @module routes/mesh-problems
 */
import type { Context } from 'hono';
import { problem } from '@dorkos/http-kit';

/**
 * Answer a request for an agent the registry does not hold.
 *
 * @param c - The Hono context.
 * @returns The response.
 */
export function agentNotFound(c: Context): Response {
  return problem(c, 'not_found', { detail: 'No agent with that id.' });
}
