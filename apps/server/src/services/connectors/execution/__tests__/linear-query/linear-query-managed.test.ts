/**
 * A checked Linear query on an account connected through a DorkOS account (DOR-5645, the Cloud
 * contract): the local check proves the Read grant with one read action the agent holds on that
 * very connection, the managed provider sends the hosted checked-query request (never naming the
 * raw action), and a hosted refusal reads as plainly as nothing having been read.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import {
  connectionOperationGrants,
  connectorManagedAuthorityOutbox,
  connectorManagedAuthorityScopes,
  connectorOperationRevisions,
  connectorProviderInstances,
  eq,
} from '@dorkos/db';
import { checkLinearQuery } from '@dork-labs/connector-providers/linear-query-check';
import { ManagedConnectorCheckedQueryRequestSchema } from '@dork-labs/connector-providers/connector-managed-checked-query-schemas';
import type {
  ConnectorExternalAccountRef,
  ConnectorProviderInstanceId,
} from '@dorkos/shared/connector-provider';
import type { ConnectorProviderExecuteCommand } from '@dorkos/shared/connector-schemas';
import { ManagedConnectorCloudError } from '../../../../core/auth/cloud-link-client.js';
import { ConnectorExecutionBroker } from '../../execution-broker.js';
import { ManagedConnectorExecutionContextStore } from '../../managed-execution-context.js';
import { ConnectorUsageStore } from '../../usage-store.js';
import {
  ManagedCloudConnectorProvider,
  type ManagedConnectorCloudPort,
} from '../../../providers/managed/managed-cloud.js';
import {
  AGENT_ID,
  ISSUE_QUERY,
  LINEAR_A,
  freshSession,
  grantRead,
  runtimePrincipal,
  useLinearQueryHarness,
} from './linear-query.fixtures.js';

const HOSTED_READ = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-01T12:00:00.000Z';

function checked() {
  const result = checkLinearQuery(ISSUE_QUERY, { id: 'DOR-1' });
  if (!result.ok) throw new Error(result.rule);
  return result.checked;
}

describe('a checked Linear query on a managed account', () => {
  const h = useLinearQueryHarness();

  /** Make the account managed: a hosted read action held, and the agent's hosted scope applied. */
  function managed() {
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

  it('proves Read with a held hosted read on that connection and sends no arguments', () => {
    managed();
    const authorized = h.linearQuery.prepare(runtimePrincipal(freshSession()), {
      connectionId: LINEAR_A,
      checked: checked(),
    });
    expect(authorized.operation.id).toBe('rev-hosted-read');
    expect(authorized.managedHostedRevisionId).toBe(HOSTED_READ);
    expect(authorized.managedGrantScopeVersion).toBe(3);
    expect(authorized.arguments).toEqual({});
    expect(authorized.managedCheckedQuery).toEqual({
      document: checked().query,
      variables: { id: 'DOR-1' },
      documentHash: checked().documentHash,
    });
  });

  it('hands the managed provider the checked query, so it never runs the proof read itself', async () => {
    managed();
    const contexts = new ManagedConnectorExecutionContextStore();
    const broker = new ConnectorExecutionBroker(
      h.authorization,
      new ConnectorUsageStore(h.db),
      { revalidate: () => true },
      () => new Date(AT),
      contexts
    );
    const principal = runtimePrincipal(freshSession());
    const preparer = h.linearQuery.preparerFor({ connectionId: LINEAR_A, checked: checked() });
    const authorized = await preparer.prepare({ principal } as never);
    await broker.executeCheckedQuery(
      {
        capabilityId: 'connectors.execute_read',
        target: {
          connectionId: LINEAR_A,
          operationRevisionId: 'rev-hosted-read',
          arguments: {},
        } as never,
        principal,
        authorityBinding: authorized.authorityBinding,
        surface: 'cli',
        signal: new AbortController().signal,
      },
      { preparer, limitResult: (result) => result, onDispatch: () => {} }
    );
    expect(h.commands).toHaveLength(1);
    expect(contexts.resolve(h.commands[0]!)?.checkedQuery).toEqual(authorized.managedCheckedQuery);
  });

  it('sends the hosted checked-query request, which parses and names no action', async () => {
    const sent: unknown[] = [];
    const provider = managedProvider(async (request) => {
      sent.push(request);
      return {
        state: 'completed',
        result: { status: 'success', data: { issue: { id: 'i1' } } },
        receipt: {
          version: 1,
          receiptId: 'receipt-1',
          logicalOperationId: 'logical-1',
          attemptId: 'attempt-1',
          attemptIndex: 1,
          outcome: 'success',
          completedAt: AT,
          recordedAt: AT,
        },
      };
    });
    await expect(provider.execute(command())).resolves.toEqual({
      status: 'success',
      data: { issue: { id: 'i1' } },
    });
    const request = ManagedConnectorCheckedQueryRequestSchema.parse(sent[0]);
    expect(request.readRevision.hostedRevisionId).toBe(HOSTED_READ);
    expect(request.managedConnectionId).toBe('managed-account-1');
    expect(JSON.stringify(sent[0])).not.toContain('LINEAR_RUN_QUERY_OR_MUTATION');
  });

  it('reads a hosted refusal as nothing read, never to try again soon', async () => {
    // The hosted service refuses a checked query it won't run with a 400 before reading anything.
    const provider = managedProvider(async () => {
      throw new ManagedConnectorCloudError('request_failed', {
        status: 400,
        cloudCode: 'invalid_request',
      });
    });
    await expect(provider.execute(command())).resolves.toMatchObject({
      status: 'error',
      code: 'MANAGED_CHECKED_QUERY_REFUSED',
      retryable: false,
    });
  });
});

function managedProvider(
  execute: ManagedConnectorCloudPort['executeManagedConnectorOperation']
): ManagedCloudConnectorProvider {
  const query = checked();
  return new ManagedCloudConnectorProvider({
    instanceId: 'managed:cloud' as ConnectorProviderInstanceId,
    cloud: { executeManagedConnectorOperation: execute } as ManagedConnectorCloudPort,
    executionContext: () => ({
      hostedRevisionId: HOSTED_READ,
      agentId: AGENT_ID,
      attemptIndex: 1,
      grantScopeVersion: 3,
      attribution: { surface: 'cli', actorKind: 'runtime', actorId: 'binding-a', sessionId: 's1' },
      checkedQuery: {
        document: query.query,
        variables: query.variables,
        documentHash: query.documentHash,
      },
    }),
  });
}

function command(): ConnectorProviderExecuteCommand {
  return {
    externalAccountRef: 'managed-account-1' as ConnectorExternalAccountRef,
    operation: {
      id: 'rev-hosted-read',
      providerInstanceId: 'managed:cloud' as ConnectorProviderInstanceId,
      toolkit: 'linear',
      operationSlug: 'LINEAR_LIST_LINEAR_PROJECTS',
      toolkitVersion: '2026-12-01',
      schemaHash: 'sha256:hosted-read',
      capabilityClassification: 'read',
      retryPolicy: 'never',
      inputSchema: {},
      discoveredAt: AT,
    },
    arguments: {},
    logicalOperationId: 'logical-1',
    attemptId: 'attempt-1',
    signal: new AbortController().signal,
    authorizeDispatch: () => true,
  };
}
