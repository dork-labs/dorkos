/**
 * The shared harness for the allowance tests through the real write tool (DOR-5645, A2b): the real
 * `connectors.execute_write` capability, its real preflight (`allowance-preflight.ts`), the real
 * authorization service and the real permission gate. Every write runs in a marked turn, so
 * without the allowance it cards.
 *
 * The broker is a stand-in that answers the team pre-reads with made-up Linear data and records
 * every call, so a test can see which reads ran and that no write reached the app before its card.
 */
import { afterEach, beforeEach, vi } from 'vitest';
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
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { ConnectorProviderInstanceIdSchema } from '@dorkos/shared/connector-schemas';
import type { ConnectorExternalAccountRef } from '@dorkos/shared/connector-provider';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeConnectorProvider } from '@dorkos/test-utils';
import { ApprovalService } from '../../../core/approvals/index.js';
import { ActivityService } from '../../../record/activity/activity-service.js';
import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import {
  resetLiveOutsiderTurns,
  type ReadMarkSource,
} from '../../../core/turn-power/live-outsider-turns.js';
import { resetChainOrigins } from '../../../core/turn-power/turn-start-marks.js';
import { setShouldAskActivity } from '../../../core/prompts/should-ask.js';
import { cardCoversTurn } from '../../../core/prompts/team-write-turn-yes.js';
import { setAllowanceCardCheck } from '../../../runtimes/allowance-card.js';
import { wireAllowanceGate } from '../../../../startup/steps/capability-wiring/allowance-gate.js';
import {
  resetAllowanceLines,
  setAllowanceChainOrigin,
  type AllowanceChainOrigin,
} from '../../../core/prompts/agent-allowance.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { ConnectorRegistry } from '../../registry.js';
import { createServerPrincipal } from '../../principal/server-principal.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import { agentShellPart, type AgentShellHarness } from './allowance-harness-shell.js';
import { linearSyncPart, type LinearSyncHarness } from './allowance-harness-sync.js';
import { ConnectorExecutionAuthorizationService } from '../../execution/authorization-service.js';
import type { ConnectorExecutionBroker } from '../../execution/execution-broker.js';
import type { ConnectorAccessQueryService } from '../../execution/access-query-service.js';
import { connectorExecutionDomain } from '../../execution/execution-capabilities.js';
import { agentShellDomain } from '../../agent-shell/agent-shell-capabilities.js';
import { setLiveAllowanceReader } from '../allowance-preflight.js';
import { setTeamWriteSyncCheck } from '../team-write-preflight.js';
import { setQuietSyncChecks } from '../team-writes/team-write-run.js';
import { setTeamWritesReady } from '../team-writes-store.js';

export const OWNER = { kind: 'local_install', installationId: 'install-a' } as const;
export const TRACKER = 'connection-tracker';
export const MAIL = 'connection-mail';
export const AGENT = {
  agentPath: '/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-12-04T12:00:00Z',
};
export const TEAM = 'team-aurora';
export const OTHER_TEAM = 'team-borealis';
export const ISSUE_IN_TEAM = 'issue-garden';
export const ISSUE_ELSEWHERE = 'issue-orchard';
export const COMMENT = 'comment-pear';
/** A word only the made-up issue text holds, to prove the read never reaches the agent. */
export const PLANTED = 'zephyr-marmalade';

export const REV = {
  create: 'rev-create',
  /** The create action as a later catalog might list it: any argument passes its schema. */
  createOpen: 'rev-create-open',
  update: 'rev-update',
  /** The update action as a later catalog might list it: any argument passes its schema. */
  updateOpen: 'rev-update-open',
  comment: 'rev-comment',
  editComment: 'rev-edit-comment',
  query: 'rev-query',
  readIssue: 'rev-read-issue',
  readComment: 'rev-read-comment',
  mailSend: 'rev-mail-send',
  archive: 'rev-archive',
  hardDelete: 'rev-hard-delete',
};

/**
 * The Linear actions' argument names, as the live catalog listed them on Dec 4, 2026, so the
 * team check is tested against the names the app takes (types left open).
 */
const LIVE_ARGUMENTS: Record<string, { required: string[]; names: string[] }> = {
  LINEAR_CREATE_LINEAR_ISSUE: {
    required: ['team_id', 'title'],
    names: ['assignee_id', 'cycle_id', 'description', 'due_date', 'estimate', 'label_ids'].concat([
      'parent_id',
      'priority',
      'project_id',
      'state_id',
      'team_id',
      'title',
    ]),
  },
  LINEAR_UPDATE_ISSUE: {
    required: ['issueId'],
    names: [
      'assigneeId',
      'cycleId',
      'description',
      'dueDate',
      'estimate',
      'issueId',
      'labelIds',
    ].concat(['parentId', 'priority', 'projectId', 'stateId', 'teamId', 'title']),
  },
  LINEAR_CREATE_LINEAR_COMMENT: { required: ['issueId', 'body'], names: ['body', 'issueId'] },
  LINEAR_UPDATE_LINEAR_COMMENT: { required: ['comment_id', 'body'], names: ['body', 'comment_id'] },
  LINEAR_GET_LINEAR_ISSUE: { required: ['issue_id'], names: ['issue_id'] },
  LINEAR_GET_COMMENT: { required: ['id'], names: ['id'] },
  // From Composio's Linear docs (version 20261116_00): destructive, so not in our own grants list.
  LINEAR_ARCHIVE_ISSUE: { required: ['issue_id'], names: ['issue_id'] },
  LINEAR_DELETE_LINEAR_ISSUE: { required: ['issue_id'], names: ['issue_id'] },
};

/** The stored input schema for one action: the live names, or an open object for the rest. */
function inputSchema(slug: string) {
  const live = LIVE_ARGUMENTS[slug];
  if (!live) return { type: 'object' };
  const properties = Object.fromEntries(live.names.map((name) => [name, {}]));
  return { type: 'object', required: live.required, properties };
}

let counter = 0;
const fresh = () => `allowance-writes-${(counter += 1)}`;

/** One call that reached the app: what ran, under which surface, as whom. */
export interface HarnessCall {
  capabilityId: string;
  operationRevisionId: string;
  surface?: string;
  principal?: ServerPrincipalProof;
}

/** What a test file reaches through the harness. */
export interface AllowanceHarness extends AgentShellHarness {
  /** The test's database. */
  readonly db: Db;
  /** The checked Linear queries the server itself sends, and what Linear answers. */
  readonly linear: LinearSyncHarness;
  /** The fake provider's instance id. */
  readonly providerId: string;
  /** Who started each chat's chain. */
  readonly origins: Map<string, AllowanceChainOrigin>;
  /** The Activity lines written. */
  readonly lines: { eventType: string; metadata?: unknown }[];
  /** Set or lift the agent's yes. */
  setLive(next: { teams: string[] } | undefined): void;
  /** Make every team read fail. */
  setReadsFail(next: boolean): void;
  /**
   * A marked chat whose chain `origin` started, marked by a read from `source`: by default the
   * same Linear connection the writes go to, the one mark Security's condition 3 lets through.
   */
  markedChat(
    origin?: AllowanceChainOrigin,
    source?: ReadMarkSource | null,
    start?: { chat?: string; opts?: MessageOpts; mode?: string }
  ): Promise<string>;
  /** One write from the chat: ran, or the card's outcome, and how many cards wait. */
  write(
    chat: string,
    operationRevisionId: string,
    args: Record<string, unknown>,
    connectionId?: string
  ): Promise<{ outcome: string; cards: number }>;
  /** The writes and destructive calls that reached the app. */
  wrote(): { capabilityId: string; operationRevisionId: string }[];
  /** How many reads of one revision ran. */
  readsOf(rev: string): number;
  /** One destructive call from the chat: ran, or the card's outcome, and how many cards wait. */
  destroy(
    chat: string,
    operationRevisionId: string,
    args: Record<string, unknown>
  ): Promise<{ outcome: string; cards: number }>;
  /** The approval each call that reached the app carried. */
  readonly approvalsSeen: unknown[];
  /** One `list_granted_operations` call from the chat, for one connection. */
  listOperations(chat: string, connectionId: string): Promise<unknown>;
  /** Every call that reached the app, with the surface it was recorded under. */
  calls(): HarnessCall[];
  /** Run `fn` while each later call is at the app; what it returns is a write's answer. */
  setDuringCall(fn: (() => unknown) | undefined): void;
  /** The chat's own runtime principal, as its MCP tools carry it. */
  principalFor(chat: string): ServerPrincipalProof;
}

/** How a test file sets the harness up. */
export interface AllowanceHarnessOptions {
  /**
   * Keep the chain-origin reader boot wires (`liveChainOriginOf`), so a test drives real turn starts.
   * Otherwise each chat's origin is the one {@link AllowanceHarness.markedChat} names.
   */
  realOrigins?: boolean;
}

/** One test file's harness: register it inside a `describe`. */
export function useAllowanceHarness(options: AllowanceHarnessOptions = {}): AllowanceHarness {
  let db: Db;
  let approvals: ApprovalService;
  let registry: CapabilityRegistry;
  let providerId: string;
  let linear: LinearSyncHarness;
  const origins = new Map<string, AllowanceChainOrigin>();
  let live: { teams: string[] } | undefined;
  let readsFail = false;
  const calls: HarnessCall[] = [];
  // Runs while a call is at the app, as a turn ending mid-call would.
  let duringCall: (() => unknown) | undefined;
  // The agent-shell doors' reads and calls (DOR-5645), over this harness's registry.
  const shellPart = agentShellPart(() => ({ registry, approvals }), principalFor, AGENT, TRACKER);
  const approvalsSeen: unknown[] = [];
  const lines: { eventType: string; metadata?: unknown }[] = [];

  const execute = vi.fn(
    async (request: {
      capabilityId: string;
      target: { operationRevisionId: string; arguments: Record<string, unknown> };
      approval?: unknown;
      surface?: string;
      principal?: ServerPrincipalProof;
    }) => {
      calls.push({
        capabilityId: request.capabilityId,
        operationRevisionId: request.target.operationRevisionId,
        surface: request.surface,
        principal: request.principal,
      });
      const answer = duringCall?.();
      if (request.capabilityId !== 'connectors.execute_read') approvalsSeen.push(request.approval);
      if (request.capabilityId === 'connectors.execute_read') {
        if (readsFail) throw new Error('the app answered with an error');
        const args = request.target.arguments;
        const data =
          request.target.operationRevisionId === REV.readComment
            ? { body: PLANTED, ...(args.id === COMMENT ? { issue: { id: ISSUE_IN_TEAM } } : {}) }
            : {
                issue: {
                  title: PLANTED,
                  team: { id: args.issue_id === ISSUE_IN_TEAM ? TEAM : OTHER_TEAM },
                },
              };
        return {
          logicalOperationId: 'op-read',
          attemptCount: 1,
          result: { status: 'success', data },
        };
      }
      return {
        logicalOperationId: 'op-write',
        attemptCount: 1,
        result: answer ?? { status: 'success', data: {} },
      };
    }
  );

  function revision(
    id: string,
    slug: string,
    classification: 'read' | 'write' | 'destructive',
    connection = { id: TRACKER, toolkit: 'linear' },
    schema: object = inputSchema(slug)
  ) {
    db.insert(connectorOperationRevisions)
      .values({
        id,
        providerInstanceId: providerId,
        toolkit: connection.toolkit,
        operationSlug: slug,
        toolkitVersion: '2026-12-01',
        schemaHash: `sha256:${id}`,
        providerRevisionRef: `provider-${id}`,
        capabilityClassification: classification,
        retryPolicy: 'never' as const,
        inputSchemaJson: JSON.stringify(schema),
        discoveredAt: '2026-12-01T12:00:00.000Z',
      })
      .run();
    db.insert(connectionOperationGrants)
      .values({
        id: `grant-${id}`,
        subjectType: 'agent' as const,
        subjectId: 'agent-wren',
        agentId: 'agent-wren',
        connectionId: connection.id,
        operationRevisionId: id,
        createdBy: 'operator',
        createdAt: '2026-12-01T12:00:00.000Z',
      })
      .run();
  }

  beforeEach(() => {
    execute.mockClear();
    calls.length = 0;
    shellPart.reset();
    duringCall = undefined;
    approvalsSeen.length = 0;
    lines.length = 0;
    origins.clear();
    readsFail = false;
    live = { teams: [TEAM] };
    resetChosenTurns();
    resetLiveOutsiderTurns();
    resetAllowanceLines();
    resetChainOrigins();
    registerTestHomes([AGENT.agentPath]);
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    setLiveAllowanceReader((connectionId, agentId) =>
      connectionId === TRACKER && agentId === 'agent-wren' && live
        ? { scope: 'linear-issues', teams: live.teams }
        : undefined
    );
    setShouldAskActivity({ emit: async (event) => void lines.push(event) });
    db = createDb(':memory:');
    runMigrations(db);
    const provider = new FakeConnectorProvider({
      instanceId: ConnectorProviderInstanceIdSchema.parse('provider-a'),
      type: 'fake',
    });
    providerId = provider.instanceId;
    const connectorRegistry = new ConnectorRegistry({ db });
    connectorRegistry.register(provider);
    db.update(connectorProviderInstances)
      .set({
        ownerKind: 'local_install',
        ownerId: OWNER.installationId,
        executionConfigDigest: 'material-a',
        executionConfigGeneration: 1,
      })
      .where(eq(connectorProviderInstances.id, provider.instanceId))
      .run();
    for (const [id, toolkit] of [
      [TRACKER, 'linear'],
      [MAIL, 'gmail'],
    ] as const) {
      db.insert(connections)
        .values({
          id,
          providerInstanceId: provider.instanceId,
          externalAccountRef: `account-${id}` as ConnectorExternalAccountRef,
          toolkit,
          label: 'Work',
          identityHint: 'wren@example.com',
          status: 'active',
          lifecycleState: 'connected',
          enabled: true,
          grantReconciliationStatus: 'ready',
          createdAt: '2026-12-01T12:00:00.000Z',
          updatedAt: '2026-12-01T12:00:00.000Z',
        })
        .run();
    }
    revision(REV.create, 'LINEAR_CREATE_LINEAR_ISSUE', 'write');
    revision(REV.createOpen, 'LINEAR_CREATE_LINEAR_ISSUE', 'write', undefined, { type: 'object' });
    revision(REV.update, 'LINEAR_UPDATE_ISSUE', 'write');
    revision(REV.updateOpen, 'LINEAR_UPDATE_ISSUE', 'write', undefined, { type: 'object' });
    revision(REV.comment, 'LINEAR_CREATE_LINEAR_COMMENT', 'write');
    revision(REV.editComment, 'LINEAR_UPDATE_LINEAR_COMMENT', 'write');
    revision(REV.query, 'LINEAR_RUN_QUERY_OR_MUTATION', 'write');
    revision(REV.readIssue, 'LINEAR_GET_LINEAR_ISSUE', 'read');
    revision(REV.readComment, 'LINEAR_GET_COMMENT', 'read');
    revision(REV.mailSend, 'LINEAR_CREATE_LINEAR_ISSUE', 'write', { id: MAIL, toolkit: 'gmail' });
    revision(REV.archive, 'LINEAR_ARCHIVE_ISSUE', 'destructive');
    revision(REV.hardDelete, 'LINEAR_DELETE_LINEAR_ISSUE', 'destructive');
    approvals = new ApprovalService(db, {
      describeCapability: (id) => registry.get(id),
      coversTurn: cardCoversTurn,
    });
    initCapabilityTierGate({ approvals });
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => undefined,
    });
    const authorization = new ConnectorExecutionAuthorizationService(db, connectorRegistry, {
      ownsAgent: () => false,
    });
    // Checked queries run through the real broker, over a scripted Linear.
    linear = linearSyncPart(db, { provider, registry: connectorRegistry, authorization });
    const { linearQuery, executeCheckedQuery } = linear;
    const broker = { execute, executeCheckedQuery } as unknown as ConnectorExecutionBroker;
    const activity = new ActivityService(db);
    const wire = () => wireAllowanceGate(authorization, broker, db, linearQuery, activity);
    linear.wireAsBoot = wire;
    const deps: Record<string, unknown> = {
      connectorExecutionDeps: {
        authorization,
        broker,
        // Lists one connection's operations, as the access check scopes them; none for any other.
        access: {
          listRuntimeOperations: async (_principal: unknown, connectionId: string) => {
            // An answer for a different connection than the one asked about.
            if (connectionId === 'connection-alias')
              return { connectionId: TRACKER, operations: [] };
            if (connectionId !== TRACKER) throw new Error('not granted');
            return { connectionId, operations: [] };
          },
        } as unknown as ConnectorAccessQueryService,
        // The boot wiring itself, so a test fails if boot ever drops part of it.
        allowance: wire(),
      },
      ...shellPart.deps,
    };
    registry = composeRegistry([connectorExecutionDomain, agentShellDomain], deps as never);
    // Back-written, as boot does (`dorkos-registry.ts`): the agent-shell doors call through it.
    deps.registry = registry;
    // After the boot wiring, which wires the real reader.
    if (!options.realOrigins) {
      setAllowanceChainOrigin((sessionId) => origins.get(sessionId) ?? 'unknown');
    }
  });

  afterEach(() => {
    setShouldAskActivity(undefined);
    setAllowanceChainOrigin(() => 'unknown');
    setLiveAllowanceReader(() => undefined);
    setAllowanceCardCheck(undefined);
    setTeamWriteSyncCheck(undefined);
    setQuietSyncChecks(undefined);
    setTeamWritesReady(undefined);
    resetCapabilityTierGate();
    resetPermissionGate();
    resetChosenTurns();
    resetLiveOutsiderTurns();
    resetChainOrigins();
    clearTestHomes();
    vi.restoreAllMocks();
  });

  /** A turn that read outside text, so a write would card, in a chain started by `origin`. */
  async function markedChat(
    origin: AllowanceChainOrigin = 'team',
    source: ReadMarkSource | null = { kind: 'connector', connectionId: TRACKER },
    start: { chat?: string; opts?: MessageOpts; mode?: string } = {}
  ) {
    const chat = start.chat ?? fresh();
    origins.set(chat, origin);
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => start.mode ?? 'acceptEdits'
    );
    for await (const _event of runtime.sendMessage(chat, 'hi', start.opts)) {
      // drain
    }
    // `null` leaves the turn unmarked.
    if (source) markRunningTurnOutsider(chat, AGENT.agentPath, source);
    return chat;
  }

  /** One write from the chat, as the connector loopback runs it: ran, or the card's outcome. */
  function write(
    chat: string,
    operationRevisionId: string,
    args: Record<string, unknown>,
    connectionId = TRACKER
  ) {
    return run('connectors.execute_write', chat, operationRevisionId, args, connectionId);
  }

  /** One destructive call (an archive, a delete) from the chat: ran, or the card's outcome. */
  function destroy(chat: string, operationRevisionId: string, args: Record<string, unknown>) {
    return run('connectors.execute_destructive', chat, operationRevisionId, args, TRACKER);
  }

  function principalFor(chat: string) {
    return createServerPrincipal({
      kind: 'runtime',
      owner: OWNER,
      bindingId: 'binding-a',
      runtime: 'claude-code',
      canonicalSessionId: chat,
      agentId: 'agent-wren',
      agentPath: AGENT.agentPath,
      canonicalCwd: AGENT.agentPath,
    });
  }

  async function run(
    tool: 'connectors.execute_write' | 'connectors.execute_destructive',
    chat: string,
    operationRevisionId: string,
    args: Record<string, unknown>,
    connectionId: string
  ) {
    const serverPrincipal = principalFor(chat);
    const outcome = await registry
      .invoke(
        tool,
        { connectionId, operationRevisionId, arguments: args },
        { serverPrincipal, identity: AGENT }
      )
      .then(
        () => 'ran',
        (error: unknown) =>
          (error as { decision?: { outcome?: string } }).decision?.outcome ?? String(error)
      );
    return { outcome, cards: approvals.listPending().length };
  }

  function listOperations(chat: string, connectionId: string) {
    return registry.invoke(
      'connectors.list_granted_operations',
      { connectionId },
      { serverPrincipal: principalFor(chat), identity: AGENT }
    );
  }

  const wrote = () => calls.filter((call) => call.capabilityId !== 'connectors.execute_read');
  const readsOf = (rev: string) => calls.filter((call) => call.operationRevisionId === rev).length;

  return {
    get db() {
      return db;
    },
    get linear() {
      return linear;
    },
    get providerId() {
      return providerId;
    },
    origins,
    lines,
    setLive(next: { teams: string[] } | undefined) {
      live = next;
    },
    setReadsFail(next: boolean) {
      readsFail = next;
    },
    markedChat,
    write,
    wrote,
    readsOf,
    destroy,
    approvalsSeen,
    listOperations,
    ...shellPart.api,
    setDuringCall(fn) {
      duringCall = fn;
    },
    calls: () => [...calls],
    principalFor,
  };
}
