/**
 * Owner review and exact permission-reconciliation HTTP boundary for connectors.
 * The owner's reads of agents' requests and the reconciliation preview are
 * capabilities the mount serves (`services/connectors/owner-requests/owner-request-capabilities.ts`,
 * DOR-4978), and so is applying a reviewed grant change
 * (`services/connectors/reconciliation/apply-capability.ts`).
 */
import { Hono, type Context } from 'hono';
import {
  ConnectorManagementReviewCreateRequestSchema,
  ConnectorManagementReviewDecisionSchema,
} from '@dorkos/shared/connector-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { ConnectorGrantExclusionError } from '../services/connectors/access/grant-exclusions.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { resolveReviewProgram, resolveReviewRequester } from '../lib/http/connector-program-bar.js';
import { readJsonBody, sendProblem, validationProblem } from '@dorkos/http-kit';
import {
  ConnectorManagementReviewError,
  type ConnectorManagementReviewService,
} from '../services/connectors/management-review-service.js';
import { ConnectorReconciliationError } from '../services/connectors/reconciliation-service.js';
import type { ConnectorRegistry } from '../services/connectors/registry.js';
import { ConnectorAgentRequestError } from '../services/connectors/agent-request-service.js';
import { ConnectorSubscriptionError } from '../services/connectors/events/subscription-store.js';
import { managedCloudErrorResponse } from './managed-cloud-error.js';
import {
  AGENT_REQUEST_PROBLEM,
  GRANT_EXCLUSION_PROBLEM,
  MANAGEMENT_REVIEW_PROBLEM,
  RECONCILIATION_PROBLEM,
  SUBSCRIPTION_PROBLEM,
  sendConnectorProblem,
} from './connector-problems.js';
import { CONNECTED_APPS } from './connector-step-up.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { PROGRAM_KEY_ROUTES as KEY } from '../services/connectors/principal/program-key-routes.js';
import {
  migrationHealthGate,
  resolveConnectorOperator,
  type ConnectorOwnerBoundaryDeps,
} from './connector-owner-boundary.js';

/** Dependencies for the connector owner-management HTTP boundary. */
export interface ConnectorManagementRouterDeps extends ConnectorOwnerBoundaryDeps {
  /** Stable connector migration health shared with every connector route. */
  readonly registry: Pick<ConnectorRegistry, 'migrationHealth'>;
  /** Durable management review lifecycle. */
  readonly reviews: Pick<
    ConnectorManagementReviewService,
    'create' | 'getProgramStatus' | 'resolve'
  >;
}

/**
 * The answer for an error a management route caught; anything it does not
 * know is thrown on, to the chain's error handler.
 */
function managementErrorResponse(c: Context<ApiEnv>, error: unknown): Response {
  if (error instanceof ConnectorAgentRequestError) {
    return sendConnectorProblem(c, AGENT_REQUEST_PROBLEM[error.code], error);
  }
  // An update choice refused at the consent boundary. The agent-request
  // service turns these into `event_selection_unavailable` itself; this keeps
  // any that reach a route honest instead of a generic failure.
  if (error instanceof ConnectorSubscriptionError) {
    return sendConnectorProblem(c, SUBSCRIPTION_PROBLEM[error.code], error);
  }
  if (error instanceof ConnectorManagementReviewError) {
    return sendConnectorProblem(c, MANAGEMENT_REVIEW_PROBLEM[error.code], error);
  }
  if (error instanceof ConnectorGrantExclusionError) {
    return sendConnectorProblem(c, GRANT_EXCLUSION_PROBLEM[error.code], error);
  }
  if (error instanceof ConnectorReconciliationError) {
    return sendConnectorProblem(c, RECONCILIATION_PROBLEM[error.code], error);
  }
  const managed = managedCloudErrorResponse(c, error);
  if (managed) return managed;
  throw error;
}

/**
 * Create the connector owner-management routes mounted at `/api/connectors`.
 *
 * @param deps - Durable services and server-owned identity resolvers.
 * @returns The strict review and reconciliation routes.
 */
export function createConnectorManagementRoutes(deps: ConnectorManagementRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // Path-less, like the Express router it replaces: every `/api/connectors`
  // request that reaches this group, its routes or the groups after it, is
  // refused while the connector migration has failed.
  router.use(migrationHealthGate(deps.registry));

  router.post('/reviews', async (c) => {
    // Who is asking: a program proving an API key, or the operator at the app.
    const outcome = resolveReviewRequester(honoRequestFacts(c), deps);
    if (!outcome.ok) return sendProblem(c, outcome.problem);
    const requester = outcome.caller;
    const input = ConnectorManagementReviewCreateRequestSchema.safeParse(
      readJsonBody(c, { emptyAs: {} })
    );
    if (!input.success) return validationProblem(c, input.error);
    try {
      const review = deps.reviews.create(requester, input.data);
      return c.json(
        requester.kind === 'program'
          ? deps.reviews.getProgramStatus(requester, review.reviewRequestId)
          : review,
        201
      );
    } catch (error) {
      return managementErrorResponse(c, error);
    }
  });

  router.on(KEY.programReview.method, KEY.programReview.path, async (c) => {
    const outcome = resolveReviewProgram(honoRequestFacts(c), deps);
    if (!outcome.ok) return sendProblem(c, outcome.problem);
    const requester = outcome.caller;
    try {
      return c.json(deps.reviews.getProgramStatus(requester, c.req.param('reviewRequestId')));
    } catch (error) {
      return managementErrorResponse(c, error);
    }
  });

  router.post('/reviews/:reviewRequestId/decision', async (c) => {
    const owner = resolveConnectorOperator(c, deps);
    if (owner instanceof Response) return owner;
    const input = ConnectorManagementReviewDecisionSchema.safeParse(
      readJsonBody(c, { emptyAs: {} })
    );
    if (!input.success) return validationProblem(c, input.error);
    const reviewRequestId = c.req.param('reviewRequestId');
    const decide = async () => {
      try {
        return c.json(await deps.reviews.resolve(owner, reviewRequestId, input.data));
      } catch (error) {
        return managementErrorResponse(c, error);
      }
    };
    // A no is immediate; a yes waits for the owner to confirm it's them (DOR-4355).
    if (input.data.decision === 'denied') return decide();
    return runFrontDoorWrite(c, {
      kind: 'connection.grant',
      target: reviewRequestId,
      input: { op: 'approve-review', reviewRequestId },
      reason: 'Approve this change to your connected apps.',
      subject: CONNECTED_APPS,
      run: decide,
    });
  });

  return router;
}
