/**
 * The person's side of agent-made access changes (spec `agent-grant-autonomy`
 * §6.2): undo one in one tap. The Needs-you item's Undo calls it. The list
 * and one change, with the agents' reasons, are capabilities the mount serves
 * (`services/connectors/owner-access/owner-access-capabilities.ts`, DOR-4978).
 *
 * Owner-only, like every grant change: an agent, an approval token or a
 * program is refused by `resolveConnectorOperator` before the service is
 * reached, so no agent undoes a change here.
 *
 * @module routes/connector-access-changes
 */
import { Hono } from 'hono';
import { ConnectorAccessChangeUndoSchema } from '@dorkos/shared/connector-exclusion-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import {
  AccessNarrowingError,
  type AccessNarrowingService,
} from '../services/connectors/access/access-narrowing.js';
import {
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';
import { CONNECTED_APPS } from './connector-step-up.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { NARROWING_PROBLEM, sendConnectorProblem } from './connector-problems.js';

/** What the access-change routes read. */
export interface ConnectorAccessChangeRouterDeps extends ConnectorOwnerBoundaryDeps {
  /** The narrowing service, for Undo. */
  readonly narrowing: Pick<AccessNarrowingService, 'undo'>;
}

/**
 * Build the access-change routes, for mounting under `/api/connectors`.
 *
 * @param deps - The owner boundary and the narrowing service.
 * @returns The routes.
 */
export function createConnectorAccessChangeRoutes(
  deps: ConnectorAccessChangeRouterDeps
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/access-changes/:changeId/reversal', async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const changeId = c.req.param('changeId');
    // An agent's change only ever took access away, so undoing it gives the
    // access back and waits for the owner to confirm it's them (DOR-4355).
    return runFrontDoorWrite(c, {
      kind: 'connection.grant',
      target: changeId,
      input: { op: 'undo-access-change', changeId },
      reason: 'Give an agent back the access it gave up.',
      subject: CONNECTED_APPS,
      run: async () => {
        try {
          const { undoId } = await deps.narrowing.undo(owner, changeId);
          return c.json(ConnectorAccessChangeUndoSchema.parse({ changeId, undoId }));
        } catch (error) {
          if (error instanceof AccessNarrowingError) {
            return sendConnectorProblem(c, NARROWING_PROBLEM[error.code], error);
          }
          throw error;
        }
      },
    });
  });

  return router;
}
