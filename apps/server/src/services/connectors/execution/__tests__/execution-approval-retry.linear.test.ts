/**
 * An allowed card plus the same call in a later turn writes to Linear exactly once.
 *
 * Unlike `execution-approval-retry.test.ts`, nothing between the MCP tool and the provider stands
 * in: the real authorization service computes the authority digest, the real tier gate and
 * approval service match the token, and the real broker dispatches to a fake provider. Each turn
 * gets its own runtime binding id, as it does in a running app, which is what broke every approved
 * connected-app write before DOR-5727 (Linear was the reported case): the retry's digest differed,
 * so the token read `wrong_action` and a second card was raised.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  createDb,
  eq,
  runMigrations,
  type Db,
} from '@dorkos/db';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import type { ConnectorProviderExecuteCommand } from '@dorkos/shared/connector-schemas';
import type { ConnectorExternalAccountRef } from '@dorkos/shared/connector-provider';
import { noopLogger } from '@dorkos/shared/logger';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../../../core/approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../core/capabilities/index.js';
import { forgetRoomTurnWords, noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { ConnectorRegistry } from '../../registry.js';
import { createServerPrincipal } from '../../principal/server-principal.js';
import { ConnectorExecutionAuthorizationService } from '../authorization-service.js';
import { connectorExecutionDomain } from '../execution-capabilities.js';
import { ConnectorExecutionBroker } from '../execution-broker.js';
import { createConnectorRuntimeMcpServer } from '../runtime-mcp-server.js';
import { ConnectorUsageStore } from '../usage-store.js';

const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
const CONNECTION_ID = 'connection-linear';
const CREATE_REVISION = 'revision-linear-create-issue';
const COMMENT_REVISION = 'revision-linear-create-comment';

/** Shaped like the provider's own Linear inputs: a defaulted optional field, titles, no strictness. */
const SCHEMAS = {
  [CREATE_REVISION]: {
    type: 'object',
    title: 'CreateLinearIssueRequest',
    properties: {
      team_id: { type: 'string', title: 'Team Id' },
      title: { type: 'string', title: 'Title' },
      description: { type: 'string', title: 'Description' },
      priority: { type: 'integer', title: 'Priority', default: 0, minimum: 0, maximum: 4 },
    },
    required: ['team_id', 'title'],
  },
  [COMMENT_REVISION]: {
    type: 'object',
    title: 'CreateLinearCommentRequest',
    properties: {
      issue_id: { type: 'string', title: 'Issue Id' },
      body: { type: 'string', title: 'Body' },
    },
    required: ['issue_id', 'body'],
  },
} as const;

interface Target {
  connectionId: string;
  operationRevisionId: string;
  arguments: Record<string, unknown>;
}

const CASES: Array<{ name: string; target: Target }> = [
  {
    name: 'a Linear issue create',
    target: {
      connectionId: CONNECTION_ID,
      operationRevisionId: CREATE_REVISION,
      arguments: { team_id: 'team-garden', title: 'Water the tomatoes', description: 'Daily.' },
    },
  },
  {
    name: 'a Linear comment',
    target: {
      connectionId: CONNECTION_ID,
      operationRevisionId: COMMENT_REVISION,
      arguments: { issue_id: 'GARDEN-12', body: 'Done for today.' },
    },
  },
];

/** One runtime turn of agent-a in a chat; every turn mints its own binding id. */
function turn(bindingId: string, canonicalSessionId: string) {
  return createServerPrincipal({
    kind: 'runtime',
    owner: OWNER,
    bindingId,
    runtime: 'claude-code',
    canonicalSessionId,
    agentId: 'agent-a',
    agentPath: '/agents/agent-a',
    canonicalCwd: '/agents/agent-a',
  });
}

function payload(result: unknown): Record<string, unknown> {
  const content = (result as { content?: Array<{ type?: unknown; text?: unknown }> }).content;
  const block = content?.[0];
  if (block?.type !== 'text' || typeof block.text !== 'string') {
    throw new Error('Expected MCP text content');
  }
  return JSON.parse(block.text) as Record<string, unknown>;
}

function seedLinear(db: Db, providerInstanceId: string) {
  db.update(connectorProviderInstances)
    .set({
      ownerKind: 'local_install',
      ownerId: OWNER.installationId,
      executionConfigDigest: 'material-a',
      executionConfigGeneration: 1,
    })
    .where(eq(connectorProviderInstances.id, providerInstanceId))
    .run();
  db.insert(connections)
    .values({
      id: CONNECTION_ID,
      providerInstanceId,
      externalAccountRef: 'provider-account-linear' as ConnectorExternalAccountRef,
      toolkit: 'linear',
      label: 'garden',
      status: 'active',
      lifecycleState: 'connected',
      enabled: true,
      grantReconciliationStatus: 'ready',
      createdAt: '2026-09-06T12:00:00.000Z',
      updatedAt: '2026-09-06T12:00:00.000Z',
    })
    .run();
  const revisions = [
    { id: CREATE_REVISION, operationSlug: 'LINEAR_CREATE_LINEAR_ISSUE' },
    { id: COMMENT_REVISION, operationSlug: 'LINEAR_CREATE_LINEAR_COMMENT' },
  ];
  db.insert(connectorOperationRevisions)
    .values(
      revisions.map((revision, index) => ({
        ...revision,
        capabilityClassification: 'write' as const,
        retryPolicy: 'never' as const,
        providerInstanceId,
        toolkit: 'linear',
        toolkitVersion: '2026-09-01',
        schemaHash: `sha256:${revision.id}`,
        providerRevisionRef: `20000000-0000-4000-8000-00000000000${index + 1}`,
        inputSchemaJson: JSON.stringify(SCHEMAS[revision.id as keyof typeof SCHEMAS]),
        discoveredAt: '2026-09-06T12:00:00.000Z',
      }))
    )
    .run();
  db.insert(connectionOperationGrants)
    .values(
      revisions.map((revision) => ({
        id: `grant-${revision.id}`,
        subjectType: 'agent' as const,
        subjectId: 'agent-a',
        agentId: 'agent-a',
        connectionId: CONNECTION_ID,
        operationRevisionId: revision.id,
        createdBy: 'operator',
        createdAt: '2026-09-06T12:00:00.000Z',
      }))
    )
    .run();
}

describe('an approved Linear write retried in a later turn', () => {
  let approvals: ApprovalService;
  let registry: ReturnType<typeof composeRegistry>;
  let dispatched: ConnectorProviderExecuteCommand[];
  let request: ReturnType<typeof vi.spyOn>;
  const open: Array<{ close: () => Promise<void> }> = [];

  beforeEach(() => {
    const db = createDb(':memory:');
    runMigrations(db);
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-linear'),
      type: 'fake',
    });
    dispatched = [];
    Object.defineProperty(provider, 'execute', {
      value: async (command: ConnectorProviderExecuteCommand) => {
        if (!(await command.authorizeDispatch())) throw new Error('Dispatch was not authorized.');
        dispatched.push(command);
        return { status: 'success' as const, data: { id: `linear-${dispatched.length}` } };
      },
    });
    const connectorRegistry = new ConnectorRegistry({ db });
    connectorRegistry.register(provider);
    seedLinear(db, provider.instanceId);
    const authorization = new ConnectorExecutionAuthorizationService(db, connectorRegistry, {
      ownsAgent: (_owner, agentId) => agentId === 'agent-a',
    });
    const broker = new ConnectorExecutionBroker(
      authorization,
      new ConnectorUsageStore(db),
      { revalidate: () => true },
      () => new Date('2026-09-06T12:00:01.000Z')
    );

    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    });
    // The turn read outside words, so a write asks a person first.
    noteRoomTurnWords('session-a', true);
    approvals = new ApprovalService(createTestDb());
    request = vi.spyOn(approvals, 'request');
    initCapabilityTierGate({ approvals });
    registry = composeRegistry([connectorExecutionDomain], {
      logger: noopLogger,
      connectorExecutionDeps: { authorization, broker, access: {} as never },
    });
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((closable) => closable.close()));
    resetCapabilityTierGate();
    resetPermissionGate();
    resetLiveOutsiderTurns();
    forgetRoomTurnWords('session-a');
    forgetRoomTurnWords('session-b');
    vi.restoreAllMocks();
  });

  /** Connect a fresh client to the connector MCP server for one turn, as a runtime does. */
  async function connectTurn(bindingId: string, sessionId = 'session-a') {
    const server = createConnectorRuntimeMcpServer(registry, turn(bindingId, sessionId));
    const client = new Client({ name: 'linear-retry-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    open.push(client, server);
    return async (target: Target, approvalToken?: unknown) =>
      payload(
        await client.callTool({
          name: 'connectors.execute_write',
          arguments: { ...target, ...(approvalToken === undefined ? {} : { approvalToken }) },
        })
      );
  }

  it.each(CASES)('writes $name exactly once, with one card', async ({ target }) => {
    const firstTurn = await connectTurn('binding-turn-1');
    const asked = await firstTurn(target);
    expect(asked).toMatchObject({ status: 'approval_required', reason: 'no_approval' });
    expect(dispatched).toHaveLength(0);

    approvals.grant(asked.approvalId as string, 'owner');

    const laterTurn = await connectTurn('binding-turn-2');
    expect(await laterTurn(target, asked.approvalToken)).toMatchObject({
      result: { status: 'success' },
    });
    expect(dispatched).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);

    // The approval was for one write: presenting it again writes nothing more.
    expect(await laterTurn(target, asked.approvalToken)).toMatchObject({
      status: 'approval_required',
      reason: 'already_used',
    });
    expect(dispatched).toHaveLength(1);
  });

  it('still refuses the same call and token from another chat of the same agent', async () => {
    // Leaving the per-turn id out of the digest must not let a yes in one chat spend in another.
    noteRoomTurnWords('session-b', true);
    const create = CASES[0]!.target;
    const asked = await (await connectTurn('binding-turn-1'))(create);
    approvals.grant(asked.approvalId as string, 'owner');
    const otherChat = await connectTurn('binding-other-chat', 'session-b');
    const refused = await otherChat(create, asked.approvalToken);
    expect(refused).toMatchObject({ status: 'approval_required', reason: 'wrong_action' });
    expect(String(refused.message)).toContain('access this call runs under changed');
    expect(dispatched).toHaveLength(0);
  });
});
