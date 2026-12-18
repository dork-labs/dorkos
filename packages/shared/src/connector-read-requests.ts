/**
 * A schedule's request to read from a connected app, written in its file as
 * `<toolkit>:<OPERATION_SLUG>` (DOR-4832).
 *
 * A schedule a package ships can't name a connected account or an operation
 * revision: both differ on every install. So its file names only the app and
 * the operation, `linear:LINEAR_LIST_LINEAR_ISSUES`, and DorkOS matches each one
 * to the owner's own account and exact revision when a person approves it
 * (`services/tasks/connector-reads/`). Only that exact pair ever runs, through
 * the rule {@link approvedConnectorReadRule} builds.
 *
 * Dependency-free: the skills package reads it in the browser.
 *
 * @module shared/connector-read-requests
 */

/** The most reads one schedule may ask for, the same cap as its allow list. */
export const MAX_CONNECTOR_READ_REQUESTS = 20;

/**
 * One request: a lowercase app id, a colon, and an uppercase operation slug. No
 * wildcard, space, path or second colon fits.
 */
const REQUEST = /^([a-z0-9][a-z0-9_-]{0,63}):([A-Z0-9][A-Z0-9_]{0,127})$/;

/**
 * One account or operation revision id the run gate accepts: letters, digits, `_` and `-`, the
 * same set as `tool-gate/approved-connector-reads.ts`, so a stored approval always builds a rule
 * the gate reads as exactly one read.
 */
export const CONNECTOR_READ_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** One parsed request. */
export interface ConnectorReadRequest {
  /** The connected app, as DorkOS names its toolkit (`linear`). */
  toolkit: string;
  /** The operation, as DorkOS's catalog names it (`LINEAR_LIST_LINEAR_ISSUES`). */
  operationSlug: string;
}

/**
 * The app and operation a request names, or `null` when it isn't exactly one.
 *
 * @param request - An entry of a schedule's `connector-reads`.
 */
export function parseConnectorReadRequest(request: string): ConnectorReadRequest | null {
  const match = REQUEST.exec(request);
  return match ? { toolkit: match[1]!, operationSlug: match[2]! } : null;
}

/**
 * Whether a request has the strict `<toolkit>:<OPERATION_SLUG>` shape.
 *
 * @param request - An entry of a schedule's `connector-reads`.
 */
export function isConnectorReadRequest(request: string): boolean {
  return REQUEST.test(request);
}

/**
 * The exact rule the run gate honors for one approved read: the account and the
 * operation revision a person approved, and nothing wider.
 *
 * @param connectionId - The owner's connected account.
 * @param operationRevisionId - The exact operation revision.
 */
export function approvedConnectorReadRule(
  connectionId: string,
  operationRevisionId: string
): string {
  if (!CONNECTOR_READ_ID.test(connectionId) || !CONNECTOR_READ_ID.test(operationRevisionId)) {
    throw new Error('A connector read id has characters the run gate would not read.');
  }
  return `mcp__dorkos__connectors_execute_read(${connectionId}:${operationRevisionId})`;
}
