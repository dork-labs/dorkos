import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MeshCore } from '@dorkos/mesh';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { createTestDb } from '@dorkos/test-utils/db';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { describeApprovalCapability } from '../../../../startup/describe-approval-capability.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { agentToolsServer } from '../../../../startup/agent-tool-reach/agent-tools-port.js';
import { runtimeHiddenToolNames } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { loopbackHold } from '../../../../startup/agent-tool-reach/loopback-hold.js';
import { createMeshToolReach } from '../../../../startup/agent-tool-reach/mesh-tool-reach.js';
import {
  createTaskToolReach,
  scheduleHistoryTurns,
} from '../../../../startup/agent-tool-reach/task-tool-reach.js';
import { setTasksEnabled } from '../../../tasks/task-state.js';
import { TaskStore } from '../../../tasks/task-store.js';
import { offeredAgentToolsReader } from '../../../../startup/agent-tool-reach/offered-agent-tools-reader.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../core/agent-identity/index.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { initPermissionGate, resetPermissionGate } from '../../../core/capabilities/index.js';
import { permissionActions } from '../../../core/permissions/index.js';
import { TraceStore } from '../../../relay/trace-store.js';
import { resolveToolVisibilityFor } from '../../../core/capabilities/catalog/tool-visibility.js';
import { agentRuntimeCallerFacts } from '../agent-runtime-server.js';
import { composeDorkOsCapabilityRegistry } from '../../../core/self-description/dorkos-registry.js';
import type {
  ConnectorRuntime,
  ServerPrincipalProof,
} from '../../../core/connections-lease/index.js';
import { CanonicalConnectorRuntimeAuthorityResolver } from '../../../connectors/principal/runtime-authority-resolver.js';
import { ConnectorRuntimePrincipalService } from '../../../connectors/principal/runtime-principal-service.js';
import { ConnectorThreadKeyRegistry } from '../../../connectors/principal/thread-keys.js';
import { installRunRecord, uninstallRunRecord } from '../../../runs/index.js';
import { createRunBindings } from '../../../runs/run-bindings.js';
import { connectorInjectionForTurn } from '../../connectors/open-connector-turn.js';
import { AgentIdentitySnapshotPrincipalPort } from '../agent-identity-snapshots.js';
import { startConnectorRuntimeMcpListener } from '../listener.js';
import { relayMessagingWitness } from './relay-messaging-witness.fixture.js';
import { spinOffWitness } from './native-spin-off.fixture.js';
import { isFullLevel } from '../../../core/turn-power/full-autonomy.js';
import { registerWitnessAgents, WITNESS_AGENT_ID } from './agent-directory-witness.fixture.js';

export { WITNESS_AGENT_ID };
const BOOT_EPOCH = '01HZY8X3K7Q4M2N6P9R5T1V0WC';

/** Synthetic delivery identifiers shared by the witness and its assertions. */
export const WITNESS_DELIVERY = { messageId: 'message-1', traceId: 'delivery-1' } as const;

/** One real, locally owned run and registry, using no model or runtime subprocess. */
export async function nativeToolsWitness(
  runtime: ConnectorRuntime,
  relay:
    | 'running'
    | 'off'
    | 'trace-blocked'
    | 'chat-off'
    | 'actions-blocked'
    | 'initiation-refused' = 'running',
  options: { unattended?: boolean; schedules?: boolean; spinOff?: boolean } = {}
) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'native-tools-witness-')));
  const chatId = randomUUID();
  const db = createTestDb();
  const mesh = new MeshCore({ db, defaultScanRoot: home, logger: noopLogger });
  const abort = new AbortController();
  let closeListener: (() => Promise<void>) | undefined;
  let spinOff: Awaited<ReturnType<typeof spinOffWitness>> | undefined;
  const dispose = async () => {
    abort.abort();
    try {
      await closeListener?.();
    } finally {
      spinOff?.dispose();
      uninstallRunRecord();
      resetAgentIdentityService();
      resetCapabilityTierGate();
      resetPermissionGate();
      setTasksEnabled(false);
      clearTestHomes();
      mesh.close();
      db.$client.close();
      await rm(home, { recursive: true, force: true });
    }
  };
  try {
    registerClaudeCodeFacts();
    registerTestHomes([home]);
    initConfigManager(path.join(home, 'test-config'));
    await registerWitnessAgents(mesh, home, runtime);
    const identityService = initAgentIdentityService(db);
    await identityService.mint({ agentPath: home, displayName: 'Witness agent' });
    const traceStore = new TraceStore(db);
    traceStore.insertSpan({
      ...WITNESS_DELIVERY,
      subject: 'relay.agent.fixture-only-subject',
      status: 'failed',
      error: 'fixture-only-error',
    });
    const messaging = await relayMessagingWitness(
      home,
      WITNESS_AGENT_ID,
      relay !== 'initiation-refused'
    );
    setTasksEnabled(options.schedules !== false);
    const taskStore = new TaskStore(db);
    if (options.spinOff && runtime !== 'computer-local') {
      spinOff = await spinOffWitness(db, mesh, home, chatId, runtime);
    }
    const registry = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      ...scheduleHistoryTurns({ resolveToolTurn: (proof) => service.resolveToolTurn(proof) }),
      spinOffTurn: { resolve: (proof) => service.resolveToolTurn(proof), isFullLevel },
      operatorDeps: {
        ...spinOff?.tools,
        transcriptReader: { listSessions: async () => [] },
        defaultCwd: home,
        dorkHome: path.join(home, 'test-config'),
        taskStore,
        tasksReach: createTaskToolReach(),
        meshCore: mesh,
        meshReach: createMeshToolReach(),
        traceStore,
        ...messaging.deps,
      },
      runningServices: () =>
        new Set(
          relay === 'off' ? [] : relay === 'chat-off' ? ['relay'] : ['relay', 'chat-connections']
        ),
    });
    const actions: PermissionConfigInput['defaults']['actions'] = {
      tasks_delete: 'ask',
      mesh_unregister: 'ask',
    };
    if (spinOff) actions.session_start = 'allowed';
    if (relay === 'trace-blocked') actions.relay_get_trace = 'blocked';
    if (relay === 'actions-blocked') {
      actions.relay_notify_user = 'blocked';
      actions.relay_disable_adapter = 'blocked';
      actions.binding_create = 'blocked';
      actions.tasks_delete = 'blocked';
      actions.mesh_list = 'blocked';
    }
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: {
          areas: {},
          actions,
        },
      }),
      // The owner set this agent to Ask. A trusted preset on its own defaults to Full.
      ...(spinOff && {
        readAgentPermissions: async () => ({ filesAndCommands: 'ask' as const }),
        personSetFilesAndCommands: () => 'ask' as const,
      }),
      listActions: () => permissionActions(registry),
    });
    const store = installRunRecord(db, {
      epoch: BOOT_EPOCH,
      ...spinOff?.run,
      ownerHolds: () => true,
    });
    const run = store.create({
      chatKey: chatId,
      status: 'running',
      openedBy: 'caller',
      origin: null,
      agentId: WITNESS_AGENT_ID,
      runtime,
    });
    const threadKeys = new ConnectorThreadKeyRegistry();
    const authority = new CanonicalConnectorRuntimeAuthorityResolver({
      owner: { kind: 'local_install', installationId: 'witness-install' },
      sessions: spinOff?.tools.runtimeRegistry ?? {
        resolveSessionRuntime: async () => ({ type: runtime, bound: true }),
        getSessionAgentPath: async () => home,
      },
      mesh,
    });
    const service = new ConnectorRuntimePrincipalService({ db, authority, threadKeys });
    await service.initializeBoot();
    const runBindings = createRunBindings(db, store);
    const principals = new AgentIdentitySnapshotPrincipalPort({
      principals: service,
      snapshotIdentity: (agentPath) => identityService.describeAgent(agentPath),
      identityWasRevoked: async (agentPath) =>
        (await identityService.describeAgent(agentPath))?.inactive === 'revoked',
      reportBound: (fact) => {
        if (!runBindings.link(fact)) throw new Error('The witness did not link to its live run');
      },
    });
    const eventQueue: StreamEvent[] = [];
    const session = {
      cwd: home,
      permissionMode: 'default' as const,
      sdkSessionId: chatId,
      eventQueue,
    };
    const binding = await principals.openTurn(
      {
        runtime,
        canonicalSessionId: chatId,
        agentPath: home,
        canonicalCwd: home,
        signal: abort.signal,
      },
      {
        isCurrent: () => !abort.signal.aborted,
        readToolTurn: () => ({
          effectiveMode: 'default',
          chosenMode: 'default',
          neverAsks: false,
          unattended: options.unattended === true,
          session,
          signal: abort.signal,
        }),
      }
    );
    const approvals = new ApprovalService(db, {
      describeCapability: (capabilityId) => describeApprovalCapability(registry, capabilityId),
    });
    initCapabilityTierGate({ approvals });
    const hold = loopbackHold(principals, approvals, (p) => service.isPrincipalCurrent(p));
    const agentServerFactory = async (principal: ServerPrincipalProof) => {
      const identity = await principals.identityFor(principal);
      if (!identity) return null;
      const visibility = await resolveToolVisibilityFor(
        identity.agentPath,
        { inactive: Boolean(identity.inactive) },
        agentRuntimeCallerFacts(principal, identity)
      );
      const runtimeHidden = runtimeHiddenToolNames(
        principal.claims,
        spinOff?.tools.runtimeRegistry.listRuntimes() ?? []
      );
      return agentToolsServer(
        { db, registry, hold },
        principal,
        identity,
        new Set([...visibility.hiddenToolNames, ...runtimeHidden]),
        runtimeHidden
      );
    };
    const listener = await startConnectorRuntimeMcpListener({
      principals,
      port: 0,
      onAgentToolsListed: (bearer) => threadKeys.noteToolsListed(bearer),
      // No external connected apps in this fixture. Doe still discovers the
      // separate protocol server, whose empty tool list is a real response.
      serverFactory: () => {
        const server = new McpServer(
          { name: 'witness-connections', version: '1' },
          { capabilities: { tools: {} } }
        );
        server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
        return server;
      },
      agentServerFactory,
    });
    closeListener = listener.close;
    const thread =
      runtime === 'codex'
        ? threadKeys.mint({
            runtime,
            canonicalSessionId: chatId,
            canonicalCwd: home,
            processKey: 'witness-process',
          })
        : undefined;
    if (thread) {
      threadKeys.attach(thread.keyId, {
        bindingId: binding.bindingId,
        canonicalSessionId: chatId,
      });
    }
    return {
      home,
      chatId,
      signal: abort.signal,
      session,
      spinOff,
      approvals,
      taskStore,
      deliveries: messaging.deliveries,
      connectionChanges: messaging.connectionChanges,
      bindingStore: messaging.bindingStore,
      mesh,
      registry,
      threadKey: thread?.key,
      threadListed: () => (thread ? threadKeys.toolListing(thread.keyId)?.listed : undefined),
      injection: connectorInjectionForTurn(
        {
          principals,
          listenerUrl: listener.url,
          agentToolsUrl: listener.agentUrl,
          readOfferedAgentTools: offeredAgentToolsReader(principals, agentServerFactory),
          isConnectorCapabilityId: () => false,
        },
        binding,
        { runtime, cwd: home, signal: abort.signal }
      ),
      /** Read the actual SQLite run, including its terminal fields. */
      readRun: () => store.get(run.id),
      endRun() {
        store.move(run, 'ended', {
          ending: 'completed',
          endedAt: store.stamp(),
        });
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** Common boot, live run and listener inputs for the runtime adapter witnesses. */
export type NativeToolsWitness = Awaited<ReturnType<typeof nativeToolsWitness>>;
