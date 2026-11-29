/**
 * The person's side of agent-made access changes (spec `agent-grant-autonomy`
 * §6.2): list them, with the agents' reasons, and undo one in one tap. The
 * Needs-you item's Undo calls the second route.
 *
 * Owner-only, like every grant change: an agent, an approval token or a
 * program is refused by `resolveConnectorOperator` before the service is
 * reached, so no agent reads a reason or undoes a change here.
 *
 * @module routes/connector-access-changes
 */
import { Hono } from 'hono';
import {
  ConnectorAccessChangeListQuerySchema,
  ConnectorAccessChangeListSchema,
  ConnectorAccessChangeSchema,
  ConnectorAccessChangeUndoSchema,
} from '@dorkos/shared/connector-exclusion-schemas';
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import type { ApiEnv } from '../http/api-chain.js';
import { readQuery } from '../http/request-query.js';
import type { AccessChangeReads } from '../services/connectors/access/access-change-ledger.js';
import {
  AccessNarrowingError,
  type AccessNarrowingService,
} from '../services/connectors/access/access-narrowing.js';
import {
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';
import {
  invalidCursor,
  isInvalidCursor,
} from '../services/core/capabilities/capability-definition.js';
import { CONNECTED_APPS } from './connector-step-up.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { problem, validationProblem } from '@dorkos/http-kit';
import { NARROWING_PROBLEM, sendConnectorProblem } from './connector-problems.js';

/** What the access-change routes read. */
export interface ConnectorAccessChangeRouterDeps extends ConnectorOwnerBoundaryDeps {
  /** The narrowing service, for Undo. */
  readonly narrowing: Pick<AccessNarrowingService, 'undo'>;
  /** The owner's reads of the access-change ledger. */
  readonly ledger: AccessChangeReads;
}

/**
 * Build the access-change routes, for mounting under `/api/connectors`.
 *
 * @param deps - The owner boundary, the narrowing service and the ledger.
 * @returns The routes.
 */
export function createConnectorAccessChangeRoutes(
  deps: ConnectorAccessChangeRouterDeps
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.get('/access-changes', (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const query = ConnectorAccessChangeListQuerySchema.safeParse(readQuery(c));
    if (!query.success) return validationProblem(c, query.error);
    try {
      return c.json(
        ConnectorAccessChangeListSchema.parse(deps.ledger.page(owner, query.data, invalidCursor))
      );
    } catch (error) {
      // A cursor this list did not give is refused, never read as page one.
      if (isInvalidCursor(error)) {
        return problem(c, 'invalid_request', { detail: INVALID_CURSOR_DETAIL });
      }
      throw error;
    }
  });

  // One change, for the Needs-you item: it reads the agent's reason here,
  // never from the notification, which agents can read too.
  router.get('/access-changes/:changeId', (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const change = deps.ledger.find(owner, c.req.param('changeId'));
    if (!change) {
      return problem(c, 'not_found', { detail: 'Nothing to show there.' });
    }
    return c.json(ConnectorAccessChangeSchema.parse(change));
  });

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
