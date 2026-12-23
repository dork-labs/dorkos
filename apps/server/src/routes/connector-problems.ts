/**
 * How each connected-app service refusal becomes a problem document
 * (DOR-4979): one code and one fixed sentence per refusal code, never the
 * error's own message. The services keep their own vocabulary for logs, the
 * agent tools and their tests; these tables are only its projection onto the
 * API. Each is total by type, so a new service code cannot reach a response
 * without a row here.
 *
 * @module routes/connector-problems
 */
import type { Context } from 'hono';
import { problemBody, sendProblem } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { logger } from '../lib/logger.js';
import type { ConnectorEventAccessError } from '../services/connectors/events/access-query-service.js';

import {
  AGENT_GONE,
  BAD_CURSOR,
  type ConnectorProblem,
} from '../services/connectors/resources/owner-refusals.js';

// The tables the capability mount also answers with live beside the connection
// doors, so the hand routes and the mount say each refusal the same way (DOR-4978).
export {
  ACCESS_QUERY_PROBLEM,
  AGENT_REQUEST_PROBLEM,
  AUTHENTICATION_FLOW_PROBLEM,
  GRANT_EXCLUSION_PROBLEM,
  LIFECYCLE_PROBLEM,
  MANAGEMENT_REVIEW_PROBLEM,
  OPERATOR_QUERY_PROBLEM,
  RECONCILIATION_PROBLEM,
  SUBSCRIPTION_PROBLEM,
  type ConnectorProblem,
} from '../services/connectors/resources/owner-refusals.js';

/** A program's reads of an agent's notifications. */
export const EVENT_ACCESS_PROBLEM: Record<ConnectorEventAccessError['code'], ConnectorProblem> = {
  credential_unavailable: {
    code: 'unauthenticated',
    detail: 'That API key isn’t valid anymore. Use another key.',
  },
  agent_not_owned: AGENT_GONE,
  invalid_cursor: BAD_CURSOR,
};

/**
 * The problem document for one mapped refusal. The service's own message goes
 * to the log, never to the caller.
 *
 * @param mapped - The refusal's row in one of the tables above.
 * @param error - The service's error, for the log line.
 * @returns The problem.
 * @internal Exported for testing.
 */
export function connectorProblemBody(mapped: ConnectorProblem, error: Error): Problem {
  logger.info('[connectors] a request was refused', { name: error.name, message: error.message });
  return problemBody(mapped.code, { detail: mapped.detail });
}

/**
 * Answer a mapped refusal ({@link connectorProblemBody}).
 *
 * @param c - The Hono context.
 * @param mapped - The refusal's row.
 * @param error - The service's error, for the log line.
 * @returns The response.
 */
export function sendConnectorProblem(c: Context, mapped: ConnectorProblem, error: Error): Response {
  return sendProblem(c, connectorProblemBody(mapped, error));
}
