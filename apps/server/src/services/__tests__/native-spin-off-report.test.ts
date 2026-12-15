/** DOR-4481: exercise the hidden native start through the real grant, turn port and report owners. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import '../conversations/chat-origin/__tests__/starter-rows.fixture.js'; // a new chat's birth writes its starter row, as on a Mac
import { MeshCore } from '@dorkos/mesh';
import { noopLogger } from '@dorkos/shared/logger';
import { CapabilityApprovalRequiredEventSchema } from '@dorkos/shared/schemas';
import type { HistoryMessage, StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createCoreToolReach } from '../../startup/agent-tool-reach/core-tool-reach.js';
import { loopbackHiddenToolNames } from '../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { loopbackHold } from '../../startup/agent-tool-reach/loopback-hold.js';
import { describeApprovalCapability } from '../../startup/describe-approval-capability.js';
import { CanonicalConnectorRuntimeAuthorityResolver } from '../connectors/principal/runtime-authority-resolver.js';
import { ConnectorRuntimePrincipalService } from '../connectors/principal/runtime-principal-service.js';
import { ConnectorThreadKeyRegistry } from '../connectors/principal/thread-keys.js';
import { ApprovalService } from '../core/approvals/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../core/capabilities/tier-enforcement.js';
import {
  invokeCapabilityAsMcpResult,
  type InSessionSurface,
} from '../core/capabilities/mcp-projection.js';
import { composeRegistry } from '../core/capabilities/registry.js';
import { initConfigManager } from '../core/config-manager.js';
import { chatStartSpinOffToolsDomain } from '../core/operator/agent-tools/start-spin-off-capability.js';
import { runtimeRegistry } from '../core/runtime-registry.js';
import { isFullLevel } from '../core/turn-power/full-autonomy.js';
import { setStartWorkService, StartWorkService } from '../extensions/start-work.js';
import { ProjectRegistry } from '../projects/project-registry.js';
import { ANA, REAL_ROOT, useRealRoomTurnDoor } from '../rooms/__tests__/room-real-door.fixture.js';
import { handOverTurn, turnPort } from '../runs/index.js';
import { CODEX_CAPABILITIES } from '../runtimes/codex/runtime-constants.js';
import { DOE_CAPABILITIES } from '../runtimes/doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../runtimes/opencode/runtime-constants.js';
import {
  setChatMessageService,
  stopChatReports,
} from '../conversations/chat-messages/chat-message-current.js';
import {
  ChatMessageStore,
  setChatMessageStore,
} from '../conversations/chat-messages/chat-message-store.js';
import { wireChatMessaging } from '../conversations/chat-messages/chat-message-wiring.js';
import { setSpinOffTurnPort } from '../conversations/chat-messages/startup/spin-off-startup.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../conversations/chat-origin/session-started-by-store.js';
import { disposeProjector } from '../session/session-state-projector.js';
import { setRunAgentResolver } from '../session/turn-port/index.js';
import { useRealComputerReads } from '../runs/__tests__/computer-reads.fixture.js';

useRealComputerReads();

const world = useRealRoomTurnDoor();
const dorkHome = join(REAL_ROOT, '.dork');
const answer = 'The sample checklist is complete.';

beforeAll(() => {
  mkdirSync(dorkHome, { recursive: true });
  vi.stubEnv('HOME', REAL_ROOT);
  vi.stubEnv('USERPROFILE', REAL_ROOT);
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(REAL_ROOT, '.claude'));
  vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
  initConfigManager(dorkHome);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(REAL_ROOT, { recursive: true, force: true });
});

it.each([
  ['opencode', 'directly', OPENCODE_CAPABILITIES],
  ['codex', 'directly', CODEX_CAPABILITIES],
  ['doe', 'directly', DOE_CAPABILITIES],
  ['codex', 'after the level drops during approval', CODEX_CAPABILITIES],
  ['doe', 'after the person declines', DOE_CAPABILITIES],
] as const)(
  '%s handles a child request %s with the matching permission and launch result',
  async (type, when, capabilities) => {
    const parent = randomUUID();
    const runtime = new FakeAgentRuntime(type);
    runtime.getCapabilities.mockReturnValue({
      ...runtime.getCapabilities(),
      permissionModes: capabilities.permissionModes,
    });
    runtime.getSessionCwd = () => ANA.home;
    const history = new Map<string, HistoryMessage[]>();
    runtime.getMessageHistory.mockImplementation(async (_, id) => history.get(id) ?? []);
    async function* reply(content: string): AsyncGenerator<StreamEvent> {
      const [id] = runtime.sendMessage.mock.calls.at(-1)!;
      const text = id === parent ? 'Received.' : answer;
      history.set(id, [
        { id: randomUUID(), role: 'user', content },
        { id: randomUUID(), role: 'assistant', content: text },
      ]);
      yield { type: 'text_delta', data: { text } };
      yield { type: 'done', data: {} };
    }
    runtime.withScenarios([reply, reply]);
    runtimeRegistry.register(runtime);
    await runtimeRegistry.persistSessionRuntime(
      parent,
      runtime.type,
      { kind: 'interactive' },
      ANA.home
    );

    const db = world.db;
    const mesh = new MeshCore({ db, defaultScanRoot: REAL_ROOT, logger: noopLogger });
    setRunAgentResolver((folder) => mesh.getByPath(folder)?.id);
    const starts = new SessionStartedByStore(db);
    setSessionStartedByStore(starts);
    setStartWorkService(
      new StartWorkService({
        store: starts,
        projects: new ProjectRegistry(),
        extensionName: (id) => id,
      })
    );
    const turns = { handOver: handOverTurn, port: turnPort };
    setSpinOffTurnPort(turns);
    const store = new ChatMessageStore(db);
    const { service, read } = wireChatMessaging({
      db,
      store,
      meshCore: () => mesh,
      roomSessionPlace: () => world.place,
      turns,
    });
    const abort = new AbortController();
    try {
      const principals = new ConnectorRuntimePrincipalService({
        db,
        threadKeys: new ConnectorThreadKeyRegistry(),
        authority: new CanonicalConnectorRuntimeAuthorityResolver({
          mesh,
          sessions: runtimeRegistry,
          owner: { kind: 'local_install', installationId: 'sample' },
        }),
      });
      await principals.initializeBoot();
      let effectiveMode: string | undefined = undefined;
      const session = { eventQueue: [] as StreamEvent[] };
      const binding = await principals.openTurn(
        {
          runtime: type,
          canonicalSessionId: parent,
          agentPath: ANA.home,
          canonicalCwd: ANA.home,
          signal: abort.signal,
        },
        {
          isCurrent: () => !abort.signal.aborted,
          readToolTurn: () => ({
            effectiveMode,
            chosenMode: 'acceptEdits',
            neverAsks: false,
            unattended: false,
            signal: abort.signal,
            session,
          }),
        }
      );
      const resolved = await principals.resolve({
        bearer: binding.bearer,
        expectedRuntime: type,
        expectedCanonicalCwd: ANA.home,
      });
      if (resolved.status !== 'resolved') throw new Error('Missing fixture parent');
      const { principal } = resolved;
      const registry = composeRegistry([chatStartSpinOffToolsDomain], {
        logger: noopLogger,
        spinOffTurn: { resolve: principals.resolveToolTurn.bind(principals), isFullLevel },
        operatorDeps: {
          defaultCwd: ANA.home,
          dorkHome,
          meshCore: mesh,
          runtimeRegistry,
          coreReach: createCoreToolReach(),
          transcriptReader: { listSessions: async () => [] },
        },
      });
      const identity = {
        agentPath: ANA.home,
        displayName: 'Ana',
        createdAt: new Date().toISOString(),
      };
      async function start(permissionMode?: string, surface?: InSessionSurface) {
        const result = await invokeCapabilityAsMcpResult(
          registry,
          'chat.start_spin_off',
          {
            cwd: ANA.home,
            runtime: runtime.type,
            permissionMode,
            prompt: 'Read the sample checklist.',
          },
          {
            sessionId: parent,
            mcpServer: 'in-session',
            serverPrincipal: principal,
            identity,
          },
          surface
        );
        const [item] = result.content;
        if (item?.type !== 'text') throw new Error('Expected the start result');
        return JSON.parse(item.text) as { sessionId: string; code?: string };
      }
      async function startDirectly() {
        expect((await start()).code).toBe('CALLER_CONTEXT_UNAVAILABLE');
        expect(runtime.sendMessage).not.toHaveBeenCalled();
        effectiveMode = 'default';
        expect((await start('acceptEdits')).code).toBe('ABOVE_YOUR_LEVEL');
        expect(runtime.sendMessage).not.toHaveBeenCalled();
        return start();
      }
      const refusal = 'Keep the checklist in this chat.';
      async function settleChildApproval(decision: 'granted' | 'denied') {
        await runtimeRegistry.saveSessionSettings(parent, { permissionMode: 'acceptEdits' });
        const saved = await runtimeRegistry.getSessionSettings(parent);
        expect(saved?.permissionMode).toBe('acceptEdits');
        effectiveMode = 'acceptEdits';
        const approvals = new ApprovalService(db, {
          describeCapability: (id) => describeApprovalCapability(registry, id),
        });
        const hidden = new Set(loopbackHiddenToolNames(type));
        const surface = await loopbackHold(principals, approvals, (p) =>
          principals.isPrincipalCurrent(p)
        )(
          {
            transport: 'loopback',
            principal,
            identity,
            hiddenToolNames: hidden,
            runtimeHiddenToolNames: hidden,
          },
          abort.signal
        );
        expect(surface).toBeDefined();
        initCapabilityTierGate({ approvals });
        initPermissionGate({
          readConfig: () => ({
            preset: 'trusted',
            defaults: { areas: {}, actions: { session_start: 'ask' } },
          }),
          readAgentPermissions: async () => undefined,
        });
        const pending = start(undefined, surface);
        try {
          const { approval } = await vi.waitFor(() => {
            const event = session.eventQueue.find(
              (row) => row.type === 'capability_approval_required'
            );
            return CapabilityApprovalRequiredEventSchema.parse(event?.data);
          });
          expect(approval.capabilityId).toBe('session_start');
          expect(approvals.getPending(approval.approvalId)).toBeDefined();
          expect(starts.childrenOf(parent)).toEqual([]);
          expect(runtime.sendMessage).not.toHaveBeenCalled();
          if (decision === 'granted') {
            // The saved preference stays higher. Only the level applied to this turn changes.
            effectiveMode = 'default';
            expect(approvals.grant(approval.approvalId)).toBeUndefined();
          } else {
            expect(approvals.deny(approval.approvalId, refusal)).toBeUndefined();
          }
          const child = await pending;
          expect(
            session.eventQueue.filter((row) => row.type === 'capability_approval_resolved')
          ).toMatchObject([{ data: { approvalId: approval.approvalId, outcome: decision } }]);
          expect(approvals.listPending()).toEqual([]);
          expect(await runtimeRegistry.getSessionSettings(parent)).toEqual(saved);
          return child;
        } catch (error) {
          abort.abort();
          await pending;
          throw error;
        } finally {
          resetPermissionGate();
          resetCapabilityTierGate();
        }
      }
      if (when === 'after the person declines') {
        expect(await settleChildApproval('denied')).toMatchObject({
          status: 'denied',
          reason: 'operator_denied',
          message: expect.stringContaining(refusal),
        });
        expect(starts.childrenOf(parent)).toEqual([]);
        expect(runtime.sendMessage).not.toHaveBeenCalled();
        expect(principals.isPrincipalCurrent(principal)).toBe(true);
        return;
      }

      const child =
        when === 'directly' ? await startDirectly() : await settleChildApproval('granted');
      expect(child).toMatchObject({
        runtime: type,
        status: 'started',
        permission: { mode: 'default', callerMode: 'default', sameAsCaller: true },
      });
      expect(starts.get(child.sessionId)).toMatchObject({
        startedBySessionId: parent,
        permissionMode: 'default',
        reportBack: true,
      });
      expect(await runtimeRegistry.getSessionAgentPath(child.sessionId)).toBe(ANA.home);
      expect(await runtimeRegistry.getSessionSettings(child.sessionId)).toMatchObject({
        permissionMode: 'default',
      });
      abort.abort();
      expect((await start()).code).toBe('CALLER_CONTEXT_UNAVAILABLE');
      await vi.waitFor(
        () => {
          expect(world.record.port.list(child.sessionId)).toMatchObject([
            { ending: 'completed', agentId: ANA.id },
          ]);
          expect(world.record.port.list(parent)[0]?.ending).toBe('completed');
        },
        { timeout: 3000 }
      );
      const reports = async () =>
        (await read.history(parent))
          .flatMap((message) => message.chatMessages ?? [])
          .filter((stamp) => stamp.kind === 'report');
      const received = await reports();
      expect(received).toMatchObject([
        { from: { chatId: child.sessionId }, text: expect.stringContaining(answer) },
      ]);
      disposeProjector(parent);
      expect(await reports()).toEqual(received);
      expect(store.listSentFrom(child.sessionId)).toMatchObject([
        { id: received[0]!.id, kind: 'report', toSessionId: parent },
      ]);
      if (when !== 'directly') {
        expect((await runtimeRegistry.getSessionSettings(parent))?.permissionMode).toBe(
          'acceptEdits'
        );
      }
      expect(starts.childrenOf(parent)).toEqual([child.sessionId]);
      expect(runtime.sendMessage.mock.calls.map(([id]) => id)).toEqual([child.sessionId, parent]);
    } finally {
      abort.abort();
      stopChatReports();
      service.stop();
      setSpinOffTurnPort(undefined);
      setChatMessageService(undefined);
      setChatMessageStore(undefined);
      setSessionStartedByStore(undefined);
      setStartWorkService(undefined);
      setRunAgentResolver(undefined);
      mesh.close();
    }
  }
);
