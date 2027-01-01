/**
 * The checked Linear query's harness on an account connected through a DorkOS account.
 */
import {
  connectionOperationGrants,
  connectorManagedAuthorityOutbox,
  connectorManagedAuthorityScopes,
  connectorOperationRevisions,
  connectorProviderInstances,
  eq,
} from '@dorkos/db';
import { AGENT_ID, LINEAR_A, grantRead, type LinearQueryHarness } from './linear-query.fixtures.js';

/** The hosted identity of the read action that proves the agent's Read. */
export const HOSTED_READ = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-01T12:00:00.000Z';

/**
 * Make the first Linear account managed: a hosted read action held, and the agent's hosted scope
 * applied.
 *
 * @param h - The harness, with its accounts in place.
 */
export function makeManaged(h: LinearQueryHarness): void {
  h.db
    .update(connectorProviderInstances)
    .set({ mode: 'managed' })
    .where(eq(connectorProviderInstances.id, h.providerId))
    .run();
  h.db
    .insert(connectorOperationRevisions)
    .values({
      id: 'rev-hosted-read',
      providerInstanceId: h.providerId,
      toolkit: 'linear',
      operationSlug: 'LINEAR_LIST_LINEAR_PROJECTS',
      toolkitVersion: '2026-12-01',
      schemaHash: 'sha256:hosted-read',
      providerRevisionRef: HOSTED_READ,
      capabilityClassification: 'read',
      retryPolicy: 'never',
      inputSchemaJson: JSON.stringify({ type: 'object' }),
      discoveredAt: AT,
    })
    .run();
  grantRead(h.db, LINEAR_A);
  h.db
    .insert(connectionOperationGrants)
    .values({
      id: 'grant-hosted-read',
      subjectType: 'agent',
      subjectId: AGENT_ID,
      agentId: AGENT_ID,
      connectionId: LINEAR_A,
      operationRevisionId: 'rev-hosted-read',
      createdBy: 'operator',
      createdAt: AT,
    })
    .run();
  const common = {
    managedConnectionId: `account-${LINEAR_A}`,
    scopeKind: 'agent_grants' as const,
    subjectId: AGENT_ID,
    scopeVersion: 3,
  };
  h.db
    .insert(connectorManagedAuthorityOutbox)
    .values({
      ...common,
      commandId: 'command-3',
      connectionId: LINEAR_A,
      providerInstanceId: h.providerId,
      executionConfigGeneration: 1,
      ownerKind: 'local_install',
      ownerId: 'install-a',
      requestHash: 'command-3',
      requestJson: '{}',
      state: 'applied',
      createdAt: AT,
      updatedAt: AT,
    })
    .run();
  h.db
    .insert(connectorManagedAuthorityScopes)
    .values({
      ...common,
      lastCommandId: 'command-3',
      lastCommandHash: 'command-3',
      updatedAt: AT,
    })
    .run();
}
