/**
 * A checked read-only Linear query on a managed account (DOR-5645): the hosted checked-query
 * request the managed provider sends in place of an exact action, and what a refusal of it means.
 *
 * The broker proved the agent's Read grant locally and picked one read revision the agent holds on
 * this connection; the request carries that revision as its proof, and the hosted service checks it
 * again, re-runs the query check, and picks the raw query action itself. The request never names
 * that action, and nothing here logs the document or its variables.
 *
 * @module services/connectors/providers/managed/managed-checked-query
 */
import {
  ManagedConnectorCheckedQueryRequestSchema,
  type ManagedConnectorCheckedQueryRequest,
} from '@dork-labs/connector-providers/connector-managed-checked-query-schemas';
import { LINEAR_QUERY_CHECK_VERSION } from '@dork-labs/connector-providers/linear-query-check';
import type { ConnectorProviderExecuteCommand } from '@dorkos/shared/connector-schemas';
import type { ManagedConnectorProviderExecutionContext } from './managed-cloud.js';

/** The checked query a managed context carries. */
export type ManagedCheckedQuery = NonNullable<
  ManagedConnectorProviderExecutionContext['checkedQuery']
>;

/**
 * The hosted checked-query request for one attempt.
 *
 * @param command - The broker's command: the attempt's ids, the account and the read revision.
 * @param context - The broker's trusted context for this exact command.
 * @param query - The checked query: the printed document, its variables and its hash.
 * @throws When the request does not parse, which re-runs the query check.
 */
export function checkedQueryRequest(
  command: ConnectorProviderExecuteCommand,
  context: ManagedConnectorProviderExecutionContext,
  query: ManagedCheckedQuery
): ManagedConnectorCheckedQueryRequest {
  return ManagedConnectorCheckedQueryRequestSchema.parse({
    version: 1,
    kind: 'checked-query',
    checkVersion: LINEAR_QUERY_CHECK_VERSION,
    logicalOperationId: command.logicalOperationId,
    attemptId: command.attemptId,
    attemptIndex: context.attemptIndex,
    managedConnectionId: command.externalAccountRef,
    agentId: context.agentId,
    ...(context.grantSubject === 'every_agent' ? { grantSubject: 'every_agent' } : {}),
    grantScopeVersion: context.grantScopeVersion,
    attribution: context.attribution,
    readRevision: {
      hostedRevisionId: context.hostedRevisionId,
      operationSlug: command.operation.operationSlug,
      toolkitVersion: command.operation.toolkitVersion,
      schemaHash: command.operation.schemaHash,
    },
    query: {
      document: query.document,
      variables: query.variables,
      documentHash: query.documentHash,
    },
  });
}
