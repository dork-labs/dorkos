/**
 * The checked Linear query's harness (DOR-5645): an own-key Linear account and a second one, a
 * mail account, the stored read and raw query actions, a scripted provider, and the real
 * authorization, query authorization, broker and capability registry over one database. Grants are
 * made per test, so each one states exactly what the agent holds.
 */
import { afterEach, beforeEach } from 'vitest';
import {
  connectionAccessLevels,
  connectionGrantExclusions,
  connectionOperationGrants,
  connections,
  connectorOperationRevisions,
  connectorProviderInstances,
  connectorUsageAttempts,
  connectorUsageTerminalReceipts,
  createDb,
  eq,
  runMigrations,
  sessionConnectionOverrides,
  type Db,
} from '@dorkos/db';
import {
  ConnectorProviderInstanceIdSchema,
  type ConnectorProviderExecuteCommand,
  type ConnectorProviderExecuteResult,
} from '@dorkos/shared/connector-schemas';
import type {
  ConnectorExternalAccountRef,
  ConnectorProvider,
} from '@dorkos/shared/connector-provider';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { ApprovalService } from '../../../../core/approvals/index.js';
import { composeRegistry, type CapabilityRegistry } from '../../../../core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import type { AuditInput } from '../../../../record/audit/audit-append.js';
import { ConnectorRegistry } from '../../../registry.js';
import { agentShellDomain } from '../../../agent-shell/agent-shell-capabilities.js';
import { createServerPrincipal } from '../../../principal/server-principal.js';
import { ConnectorExecutionAuthorizationService } from '../../authorization-service.js';
import { ConnectorExecutionBroker } from '../../execution-broker.js';
import { connectorExecutionDomain } from '../../execution-capabilities.js';
import { LinearQueryAuthorization } from '../../linear-query/linear-query-authorization.js';
import { LINEAR_QUERY_CAPABILITY_ID } from '../../linear-query/linear-query-capability.js';
import { ConnectorUsageStore } from '../../usage-store.js';
import { recordLinearQuery } from '../../../../../startup/steps/capability-wiring/linear-query-audit.js';

export const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
export const LINEAR_A = 'connection-linear-a';
export const LINEAR_B = 'connection-linear-b';
export const MAIL = 'connection-mail';
export const AGENT_ID = 'agent-wren';
export const AGENT = {
  agentPath: '/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-12-01T12:00:00.000Z',
};
export const REV = {
  readIssue: 'rev-linear-read-issue',
  listTeams: 'rev-linear-list-teams',
  raw: 'rev-linear-raw-query',
  mailRead: 'rev-mail-read',
} as const;

/** A query of flow's own shape: named, with a variable and a fragment. */
export const ISSUE_QUERY = `query FlowIssue($id: String!) {
  issue(id: $id) { ...Core   state { name } }
}
fragment Core on Issue { id identifier title }`;

const AT = '2026-12-01T12:00:00.000Z';

/** Composio's raw query action, as its input schema reads. */
const RAW_SCHEMA = {
  type: 'object',
  properties: {
    query_or_mutation: { type: 'string', title: 'Query Or Mutation' },
    variables: { type: 'object', title: 'Variables', default: {} },
  },
  required: ['query_or_mutation'],
};

/** What every test reaches. */
export interface LinearQueryHarness {
  db: Db;
  providerId: string;
  /** The commands the provider received. */
  commands: ConnectorProviderExecuteCommand[];
  /** What the provider answers next; a success with a small page when empty. */
  answers: ConnectorProviderExecuteResult[];
  /** Runs inside the provider, before its last re-check: a test's revoke. */
  beforeDispatch?: () => void;
  /** Runs inside the provider, after it sent and before it answers: a test's wait. */
  during?: (command: ConnectorProviderExecuteCommand) => void | Promise<void>;
  /** A real provider to run each command through instead of the scripted one. */
  through?: Pick<ConnectorProvider, 'execute'>;
  /** Every audit row written. */
  audit: AuditInput[];
  authorization: ConnectorExecutionAuthorizationService;
  linearQuery: LinearQueryAuthorization;
  broker: ConnectorExecutionBroker;
  registry: CapabilityRegistry;
}

/** A chat's own runtime principal, for one session. */
export function runtimePrincipal(sessionId: string) {
  return createServerPrincipal({
    kind: 'runtime',
    owner: OWNER,
    bindingId: `binding-${sessionId}`,
    runtime: 'claude-code',
    canonicalSessionId: sessionId,
    agentId: AGENT_ID,
    agentPath: AGENT.agentPath,
    canonicalCwd: AGENT.agentPath,
  });
}

let sessions = 0;
/** A fresh session id, so no test reads another's marks. */
export const freshSession = () => `session-linear-${(sessions += 1)}`;

function connection(db: Db, providerId: string, id: string, toolkit: string) {
  db.insert(connections)
    .values({
      id,
      providerInstanceId: providerId,
      externalAccountRef: `account-${id}` as ConnectorExternalAccountRef,
      toolkit,
      label: id,
      status: 'active',
      lifecycleState: 'connected',
      enabled: true,
      grantReconciliationStatus: 'ready',
      createdAt: AT,
      updatedAt: AT,
    })
    .run();
}

function revision(
  db: Db,
  providerId: string,
  id: string,
  slug: string,
  classification: 'read' | 'write' | 'destructive',
  toolkit = 'linear',
  inputSchema: Record<string, unknown> = { type: 'object' }
) {
  db.insert(connectorOperationRevisions)
    .values({
      id,
      providerInstanceId: providerId,
      toolkit,
      operationSlug: slug,
      toolkitVersion: '2026-12-01',
      schemaHash: `sha256:${id}`,
      providerRevisionRef: `provider-${id}`,
      capabilityClassification: classification,
      retryPolicy: 'never' as const,
      inputSchemaJson: JSON.stringify(inputSchema),
      discoveredAt: AT,
    })
    .run();
}

/** Give the agent the Read level on one account: the level and each read action on it. */
export function grantRead(
  db: Db,
  connectionId: string,
  opts: { level?: boolean; subject?: 'agent' | 'every_agent' } = {}
): void {
  const subject = opts.subject ?? 'agent';
  const who =
    subject === 'agent'
      ? { subjectType: 'agent' as const, subjectId: AGENT_ID, agentId: AGENT_ID }
      : { subjectType: 'every_agent' as const, subjectId: 'every_agent', agentId: null };
  for (const rev of connectionId === MAIL ? [REV.mailRead] : [REV.readIssue, REV.listTeams]) {
    db.insert(connectionOperationGrants)
      .values({
        id: `grant-${subject}-${connectionId}-${rev}`,
        ...who,
        connectionId,
        operationRevisionId: rev,
        createdBy: 'operator',
        createdAt: AT,
      })
      .run();
  }
  if (opts.level === false) return;
  db.insert(connectionAccessLevels)
    .values({ ...who, connectionId, level: 'read', createdBy: 'operator', updatedAt: AT })
    .run();
}

/** Leave the agent out of an account's every-agent share. */
export function excludeAgent(db: Db, connectionId: string): void {
  db.insert(connectionGrantExclusions)
    .values({
      id: `exclusion-${connectionId}`,
      agentId: AGENT_ID,
      connectionId,
      createdBy: 'operator',
      createdAt: AT,
    })
    .run();
}

/** Turn an account off for one chat. */
export function turnOffForChat(db: Db, sessionId: string, connectionId: string): void {
  db.insert(sessionConnectionOverrides)
    .values({
      sessionId,
      agentId: AGENT_ID,
      connectionId,
      state: 'detached',
      needsReconciliation: false,
      updatedAt: AT,
    })
    .run();
}

/** Let one chat's own setting decide its access to an account, with every read given to it. */
export function chatDecides(db: Db, sessionId: string, connectionId: string): void {
  db.insert(sessionConnectionOverrides)
    .values({
      sessionId,
      agentId: AGENT_ID,
      connectionId,
      state: 'attached',
      needsReconciliation: false,
      updatedAt: AT,
    })
    .run();
  for (const rev of [REV.readIssue, REV.listTeams]) {
    db.insert(connectionOperationGrants)
      .values({
        id: `grant-session-${sessionId}-${rev}`,
        subjectType: 'session',
        subjectId: sessionId,
        agentId: AGENT_ID,
        connectionId,
        operationRevisionId: rev,
        createdBy: 'operator',
        createdAt: AT,
      })
      .run();
  }
}

/** Every usage attempt with its terminal outcome, oldest first. */
export function usageRows(db: Db) {
  return db
    .select({
      argumentsHash: connectorUsageAttempts.argumentsHash,
      surface: connectorUsageAttempts.surface,
      outcome: connectorUsageTerminalReceipts.outcome,
      errorCode: connectorUsageTerminalReceipts.errorCode,
    })
    .from(connectorUsageAttempts)
    .leftJoin(
      connectorUsageTerminalReceipts,
      eq(connectorUsageTerminalReceipts.attemptId, connectorUsageAttempts.attemptId)
    )
    .all();
}

/** The harness: one database, the real services, and a registry with the connector domain. */
export function useLinearQueryHarness(): LinearQueryHarness {
  const h = { commands: [], answers: [], audit: [] } as unknown as LinearQueryHarness;

  beforeEach(() => {
    h.db = createDb(':memory:');
    runMigrations(h.db);
    h.commands.length = 0;
    h.answers.length = 0;
    h.audit.length = 0;
    h.during = undefined;
    h.beforeDispatch = undefined;
    h.through = undefined;
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
    });
    Object.defineProperty(provider, 'execute', {
      value: async (command: ConnectorProviderExecuteCommand) => {
        if (h.through) return h.through.execute(command);
        h.beforeDispatch?.();
        if (!(await command.authorizeDispatch())) {
          return {
            status: 'error' as const,
            code: 'AUTHORITY_CHANGED_BEFORE_DISPATCH',
            message: 'Access changed before the operation was sent.',
            retryable: false,
          };
        }
        h.commands.push(command);
        await h.during?.(command);
        return h.answers.shift() ?? { status: 'success' as const, data: { issue: { id: 'i1' } } };
      },
    });
    const connectorRegistry = new ConnectorRegistry({ db: h.db });
    connectorRegistry.register(provider);
    h.providerId = provider.instanceId;
    h.db
      .update(connectorProviderInstances)
      .set({
        ownerKind: 'local_install',
        ownerId: OWNER.installationId,
        executionConfigDigest: 'material-a',
        executionConfigGeneration: 1,
      })
      .where(eq(connectorProviderInstances.id, provider.instanceId))
      .run();
    connection(h.db, h.providerId, LINEAR_A, 'linear');
    connection(h.db, h.providerId, LINEAR_B, 'linear');
    connection(h.db, h.providerId, MAIL, 'gmail');
    revision(h.db, h.providerId, REV.readIssue, 'LINEAR_GET_LINEAR_ISSUE', 'read');
    revision(h.db, h.providerId, REV.listTeams, 'LINEAR_LIST_LINEAR_TEAMS', 'read');
    revision(
      h.db,
      h.providerId,
      REV.raw,
      'LINEAR_RUN_QUERY_OR_MUTATION',
      'destructive',
      'linear',
      RAW_SCHEMA
    );
    revision(h.db, h.providerId, REV.mailRead, 'GMAIL_FETCH_EMAILS', 'read', 'gmail');
    h.authorization = new ConnectorExecutionAuthorizationService(h.db, connectorRegistry, {
      ownsAgent: () => false,
    });
    h.linearQuery = new LinearQueryAuthorization(h.db, connectorRegistry);
    h.broker = new ConnectorExecutionBroker(
      h.authorization,
      new ConnectorUsageStore(h.db),
      { revalidate: () => true },
      () => new Date('2026-12-01T12:00:01.000Z')
    );
    const approvals = new ApprovalService(h.db, { describeCapability: () => undefined });
    initCapabilityTierGate({ approvals });
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    initAuditTrail({
      log: {
        record: (input: AuditInput) => {
          h.audit.push(input);
          return input;
        },
      },
      accounts: {
        forAgentIdentity: () => ({ accountId: AGENT_ID, kind: 'agent', name: 'Wren' }),
        system: () => ({ accountId: 'system', kind: 'system', name: 'DorkOS' }),
      },
    } as never);
    const deps = {
      connectorExecutionDeps: {
        authorization: h.authorization,
        broker: h.broker,
        linearQuery: { authorization: h.linearQuery, audit: recordLinearQuery },
        access: {},
      },
      // The agent-shell bar's reads: every chat runs a turn, and its principal is its own.
      chatTurnDeps: {
        agentIdForPath: (agentPath: string) =>
          agentPath === AGENT.agentPath ? AGENT_ID : undefined,
        resolveChat: (chat: string) => chat,
        liveRun: () => ({ agentId: AGENT_ID }),
        projectorBusy: () => false,
        chatAgentPath: async () => AGENT.agentPath,
      },
      agentShellPrincipals: { forChat: async (chat: string) => runtimePrincipal(chat) },
    } as Record<string, unknown>;
    h.registry = composeRegistry([connectorExecutionDomain, agentShellDomain], deps as never);
    deps.registry = h.registry;
  });

  afterEach(() => {
    resetAuditTrail();
    resetCapabilityTierGate();
    resetPermissionGate();
    resetLiveOutsiderTurns();
  });

  return h;
}

/** One query through the registry, as the shell read door calls it. */
export function invokeQuery(
  h: LinearQueryHarness,
  sessionId: string,
  linearQuery: { document: string; variables?: Record<string, unknown> },
  opts: { connectionId?: string; surface?: 'cli' | 'mcp' } = {}
) {
  return h.registry.invoke(
    LINEAR_QUERY_CAPABILITY_ID,
    { connectionId: opts.connectionId ?? LINEAR_A, linearQuery },
    {
      serverPrincipal: runtimePrincipal(sessionId),
      identity: AGENT,
      connectorSurface: opts.surface ?? 'cli',
      ...(opts.surface === 'mcp' ? {} : { auditSurface: 'flow-cli' as const }),
    }
  );
}

/** The refusal's code (or rule) a call threw, or `ran`. */
export async function outcomeOf(call: Promise<unknown>): Promise<string> {
  return call.then(
    () => 'ran',
    (error: { payload?: { code?: string; rule?: string } }) => error.payload?.code ?? String(error)
  );
}

/** One read through the agent-shell read door, from a chat, as `flow` sends it. */
export function shellRead(h: LinearQueryHarness, chat: string, input: Record<string, unknown>) {
  return h.registry.invoke('connectors.shell_execute_read', input, {
    identity: { ...AGENT, chatId: chat },
    request: { agentShellDoor: true } as never,
    retryChannel: 'http-header',
  });
}

/** The refusal a call threw: its payload, or nothing when it ran. */
export function refusalOf(call: Promise<unknown>): Promise<{ payload?: Record<string, unknown> }> {
  return call.then(
    () => ({}),
    (error: { payload?: Record<string, unknown> }) => error
  );
}
