/**
 * Asking the owner to review a change to a connected account, as a capability the mount serves on
 * `POST /api/connectors/reviews` (DOR-4978).
 *
 * Two callers pass its bar (`http.callerBar: 'connector-requester'`): a program by its API key,
 * which needs Full autonomy, and the owner in the app. The handler reads who asked from `context.connectorRequester`, never
 * from the input. It changes nothing by itself: the owner decides on
 * `POST /api/connectors/reviews/{reviewRequestId}/decision`. The owner reads back the whole
 * request, a program only how it stands. No agent passes and there is no MCP tool: an agent asks
 * with `connectors_request_connection`.
 *
 * @module services/connectors/program-doors/review-request-capability
 */
import { z } from 'zod';
import {
  ConnectorManagementReviewCreateRequestSchema,
  ConnectorManagementReviewItemSchema,
  ConnectorProgramReviewStatusSchema,
} from '@dorkos/shared/connector-schemas';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { connectionOwnerDepsOf, managementRefusal } from '../resources/owner-capabilities.js';

const REQUEST_REVIEW_ID = 'connectors.request_review';

/** `connectors.request_review`: ask the owner to review one account change. */
export const requestReviewCapability = defineCapability({
  id: REQUEST_REVIEW_ID,
  title: 'Ask the owner to review an account change',
  description:
    'Create one request for a change to the connected accounts. Nothing changes until the owner ' +
    'approves it. `idempotencyKey` names one request: the same one again answers the same. A ' +
    'program (by a personal API key at Full autonomy) reads back how it stands and where the ' +
    'owner reviews it; the owner, in the app, the whole request.',
  tier: 'act',
  area: null,
  areaNote: 'a program’s or the owner’s own request; agents use connectors_request_connection',
  // The network list lets this path through, with no rule of its own: it only asks.
  network: 'handler-rules',
  input: ConnectorManagementReviewCreateRequestSchema,
  output: z.union([ConnectorManagementReviewItemSchema, ConnectorProgramReviewStatusSchema]),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/reviews',
      stability: 'stable',
      success: 201,
      precheck: 'connector-store',
      callerBar: 'connector-requester',
    },
  },
  invoke: async (deps, input, context) => {
    const requester = context.connectorRequester;
    if (!requester) throw new Error('No requester was resolved for this call.');
    try {
      const { reviews } = connectionOwnerDepsOf(deps);
      const review = reviews.create(requester, input);
      return requester.kind === 'program'
        ? reviews.getProgramStatus(requester, review.reviewRequestId)
        : review;
    } catch (error) {
      managementRefusal(deps, REQUEST_REVIEW_ID, error);
    }
  },
});
