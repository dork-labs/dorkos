/**
 * The allowance harness's checked-query part: the real query authorization and the real broker over
 * a scripted Linear, for the reads the server makes itself before a team write. The agent holds a
 * level on the connection, and the raw query action is stored as destructive and in no grant, as
 * the live catalog has it.
 */
import { connectionAccessLevels, connectorOperationRevisions, type Db } from '@dorkos/db';
import type {
  ConnectorProviderExecuteCommand,
  ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';
import type { FakeConnectorProvider } from '@dorkos/test-utils';
import type { ConnectorExecutionAuthorizationService } from '../../execution/authorization-service.js';
import { ConnectorExecutionBroker } from '../../execution/execution-broker.js';
import { LinearQueryAuthorization } from '../../execution/linear-query/linear-query-authorization.js';
import { ConnectorUsageStore } from '../../execution/usage-store.js';
import type { ConnectorRegistry } from '../../registry.js';

const CONNECTION = 'connection-tracker';
const AGENT_ID = 'agent-wren';
/** Later than the harness's other revisions, so it is the newest raw query action. */
const AT = '2026-12-02T12:00:00.000Z';

const RAW_SCHEMA = {
  type: 'object',
  properties: { query_or_mutation: { type: 'string' }, variables: { type: 'object' } },
  required: ['query_or_mutation'],
};

/** One query as Linear got it. */
export interface SentQuery {
  /** The GraphQL document. */
  readonly document: string;
  /** Its variables. */
  readonly variables: Record<string, unknown>;
}

/** What a test reaches through the checked-query part. */
export interface LinearSyncHarness {
  /** The real query authorization. */
  readonly linearQuery: LinearQueryAuthorization;
  /** The real broker's checked-query dispatch. */
  readonly executeCheckedQuery: ConnectorExecutionBroker['executeCheckedQuery'];
  /** Wire the gates again exactly as boot does, over any stand-in a test file set. */
  wireAsBoot: () => void;
  /** Every query that reached Linear. */
  readonly sent: SentQuery[];
  /** What Linear answers a query with; the wrapper is added. Set by a test. */
  answer: (query: SentQuery) => unknown;
  /** Replace the provider's whole result, wrapper included; may never settle. */
  result?: () => Promise<ConnectorProviderExecuteResult>;
}

/**
 * The checked-query part of one harness.
 *
 * @param db - The harness's database, with its connection and revisions in place.
 * @param services - The harness's provider, registry and authorization.
 */
export function linearSyncPart(
  db: Db,
  services: {
    provider: FakeConnectorProvider;
    registry: ConnectorRegistry;
    authorization: ConnectorExecutionAuthorizationService;
  }
): LinearSyncHarness {
  db.insert(connectorOperationRevisions)
    .values({
      id: 'rev-raw-query',
      providerInstanceId: services.provider.instanceId,
      toolkit: 'linear',
      operationSlug: 'LINEAR_RUN_QUERY_OR_MUTATION',
      toolkitVersion: '2026-12-02',
      schemaHash: 'sha256:rev-raw-query',
      providerRevisionRef: 'provider-rev-raw-query',
      capabilityClassification: 'destructive',
      retryPolicy: 'never' as const,
      inputSchemaJson: JSON.stringify(RAW_SCHEMA),
      discoveredAt: AT,
    })
    .run();
  db.insert(connectionAccessLevels)
    .values({
      subjectType: 'agent',
      subjectId: AGENT_ID,
      agentId: AGENT_ID,
      connectionId: CONNECTION,
      level: 'read-write',
      createdBy: 'operator',
      updatedAt: AT,
    })
    .run();
  const broker = new ConnectorExecutionBroker(services.authorization, new ConnectorUsageStore(db), {
    revalidate: () => true,
  });
  const part: LinearSyncHarness = {
    linearQuery: new LinearQueryAuthorization(db, services.registry),
    executeCheckedQuery: (input, call) => broker.executeCheckedQuery(input, call),
    wireAsBoot: () => {},
    sent: [],
    answer: () => ({}),
  };
  Object.defineProperty(services.provider, 'execute', {
    value: async (command: ConnectorProviderExecuteCommand) => {
      if (!(await command.authorizeDispatch())) throw new Error('access changed');
      const { query_or_mutation: document, variables } = command.arguments as {
        query_or_mutation: string;
        variables: Record<string, unknown>;
      };
      part.sent.push({ document, variables });
      if (part.result) return part.result();
      return {
        status: 'success' as const,
        data: {
          composio_execution_message: null,
          data: part.answer({ document, variables }),
          errors: null,
          extensions: null,
        },
      };
    },
  });
  return part;
}
