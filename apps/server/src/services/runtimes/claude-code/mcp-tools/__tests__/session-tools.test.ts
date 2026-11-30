import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../../core/agent-identity/agent-identity-service.js';
import {
  createInSessionContextResolver,
  resolveAgentHome,
} from '../../../../core/agent-identity/index.js';
import { createCanUseTool } from '../../messaging/interactive-handlers.js';
/**
 * `session_start` (spec `claude-account-fleet` D5): an agent starts a session
 * of its own, optionally on a named account. The session always runs as the
 * calling agent; every refusal starts nothing and leaves no settings row; a
 * named account needs the account policy; the mode is the calling chat's own
 * level or lower, never higher (spec `inherited-start-permission`); the launch
 * cap holds; and every started session leaves one Activity entry.
 *
 * The launch service is real here, down to the dispatcher, so what reaches the
 * turn (the account hint, the origin, the cap) is what production sends.
 */
import { watchNotStarted } from '../../../../session/launch/turn-not-started.js';
import {
  ChatReportBack,
  type ChatReportBackDeps,
} from '../../../../session/chat-messages/chat-report-back.js';
import {
  getSpinOffStartup,
  SPIN_OFF_START_TIMEOUT_MS,
} from '../../../../session/chat-messages/startup/spin-off-startup.js';
import { wireSpinOffStartup } from '../../../../session/chat-messages/startup/wire-spin-off-startup.js';
import {
  setChatMessageService,
  setRoomSeatReports,
} from '../../../../session/chat-messages/chat-message-current.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { SessionCapacityError } from '@dorkos/shared/running-chats';
import type { MeshCore } from '@dorkos/mesh';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import type { PermissionMode } from '@dorkos/shared/types';
import type { AccountAdvisor } from '@dorkos/extension-api/server';
import { USER_CONFIG_DEFAULTS, type UserConfig } from '@dorkos/shared/config-schema';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtime-constants.js';
import { creditsClaudeRoot } from '../../credits-root.js';
import { CODEX_CAPABILITIES } from '../../../codex/runtime-constants.js';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { setMarkedFullActivity } from '../../../../core/turn-power/full-autonomy.js';
import {
  noteRoomTurnWords,
  roomTurnReadOutsideWords,
} from '../../../../core/turn-power/outside-words.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../../../core/capabilities/index.js';
import { memoryDomain } from '../../../../memory/memory-capabilities.js';
import { resetMemoryProvider } from '../../../../memory/index.js';
import { liveOutsideTurnCheck } from '../../../../session/local-browser/outside-turn.js';

const runtimes = vi.hoisted(() => new Map<string, unknown>());
/** The folders the mocked boundary lets through. */
const boundaryRoots = vi.hoisted(() => ['/work']);

// Whether the new session runs on DorkOS credits, and what they cover (DOR-2636).
const credits = vi.hoisted(() => ({ onCredits: false }));
vi.mock('../../../../core/cloud/credits-model-gate.js', () => ({
  sessionRunsOnCredits: vi.fn(async () => credits.onCredits),
  creditsModelRefusal: vi.fn(async (_runtime: unknown, model: string) =>
    model === 'opus' ? 'DorkOS credits don’t cover that model. Pick one from the model menu.' : null
  ),
}));
/** The stored settings rows `getSessionSettings` answers from, by session id. */
const storedSettings = vi.hoisted(() => new Map<string, { permissionMode?: string }>());
const nativeAccounts = vi.hoisted(() => new Map<string, string>());
vi.mock('../../../../core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
    getNativeSessionAccount: vi.fn((id: string) => nativeAccounts.get(id) ?? null),
    getSessionSettings: vi.fn(async (id: string) => storedSettings.get(id) ?? null),
    has: vi.fn((type: string) => runtimes.has(type)),
    get: vi.fn((type: string) => runtimes.get(type)),
    getDefaultType: vi.fn(() => 'claude-code'),
    persistSessionRuntime: vi.fn(async () => true),
    resolveForSession: vi.fn(async () => runtimes.get('claude-code')),
    // resolveChatPlace reads ownership through this; a new chat is unbound.
    resolveForSessionWithOwnership: vi.fn(async () => ({
      runtime: runtimes.get('claude-code'),
      bound: false,
    })),
    saveSessionSettings: vi.fn(async () => undefined),
    discardSessionSettings: vi.fn(async () => undefined),
  },
}));
vi.mock('../../../../../lib/boundary.js', () => ({
  // The protected-folder rule finds the home folder through this (DOR-4060).
  expandTilde: (p: string) => (p === '~' ? (process.env.HOME ?? '/') : p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => {
    if (!boundaryRoots.some((root) => p.startsWith(root))) {
      throw new Error('Access denied: path outside directory boundary');
    }
    return p;
  }),
}));
vi.mock('../../../../core/usage-reporter.js', () => ({ reportUsageEvent: vi.fn() }));
vi.mock('../../../../workspace/room-session-place.js', () => ({
  resolveSessionCwdWithRoom: vi.fn(async (opts: { cwd?: string }) => ({
    rung: 'explicit',
    cwd: opts.cwd,
  })),
}));
vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn(async () => null) }));
vi.mock('../../../../session/session-state-projector.js', async (importOriginal) => ({
  // The real module for everything the in-session tool set loads; only the
  // projector the launch creates is a stand-in.
  ...(await importOriginal<object>()),
  getOrCreateProjector: vi.fn(() => ({ cwd: undefined })),
}));
vi.mock('../../../../session/projector-persistence.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  persistenceModeFor: vi.fn(() => 'none'),
}));
vi.mock('../../../../observability/dispatch-buffers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../observability/dispatch-buffers.js')>()),
  recordDispatchStart: vi.fn(),
  recordDispatchEnd: vi.fn(),
}));
// What a person set for the caller and whether a card is raised (DOR-3147),
// read from the gate and the person-set record in production.
const startFacts = vi.hoisted(() => ({
  value: { personSetStop: null as string | null, fullUnnamedAllowed: true },
}));
vi.mock('../session-start-facts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../session-start-facts.js')>()),
  startLevelFacts: async () => startFacts.value,
}));
vi.mock('../../../../session/message-dispatcher.js', () => ({
  dispatchMessage: vi.fn(async (opts: { sessionId: string }) => ({
    accepted: true,
    canonicalId: `canon-${opts.sessionId}`,
    outcome: { kind: 'started', messageId: 'm-1' },
    queued: false,
    queuePosition: 0,
  })),
  onDispatchLifecycle: vi.fn(() => () => undefined),
}));

import { runtimeRegistry } from '../../../../core/runtime-registry.js';
import { readManifest } from '@dorkos/shared/manifest';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import { dispatchMessage } from '../../../../session/message-dispatcher.js';
import { setAccountUsageStore } from '../../../../core/usage/current-usage-store.js';
import type { AccountUsageStore } from '../../../../core/usage/account-usage-store.js';
import type { RuntimeAccount } from '../../../../core/usage/runtime-accounts.js';
import {
  ADVISOR_TIMEOUT_MS,
  __resetAccountAdvisorForTests,
  registerAccountAdvisor,
} from '../../../../core/usage/account-advisor.js';
import { ADVISOR_FAILED_REASON } from '../../../../core/usage/account-ranking.js';
import { getRunRecord } from '../../../../runs/index.js';
import {
  AGENT_LAUNCH_MAX_LIVE,
  dispatchSessionMessage,
  isSessionLaunchRefusal,
} from '../../../../session/launch/launch-session.js';
import {
  launchPlaceRefusal,
  isProtectedLaunchFolder,
  NOT_THE_CALLER_MESSAGE,
  OTHER_AGENTS_HOME_MESSAGE,
  PROTECTED_CHAT_MESSAGE,
  PROTECTED_DEFAULT_FOLDER_MESSAGE,
  PROTECTED_FOLDER_MESSAGE,
} from '../../../../session/launch/launch-caller.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { resolveLaunchAccountRoot as resolveLaunch } from '../../claude-config-dir.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import type { AgentIdentity } from '../../../../core/agent-identity/index.js';
import { chatStartSpinOffToolsDomain } from '../../../../core/operator/agent-tools/start-spin-off-capability.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { invokeCapabilityAsMcpResult } from '../../../../core/capabilities/mcp-projection.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { DEFAULT_CWD } from '../../../../../lib/resolve-root.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../../../../session/origin/session-started-by-store.js';
import { StartWorkService, setStartWorkService } from '../../../../extensions/start-work.js';
import { queuedChatCaller } from '../../../../work-queue/work-queue-wiring.js';
import { WorkClaimService } from '../../../../session/claims/work-claim-service.js';
import { setWorkClaims } from '../../../../session/claims/work-claim-current.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../../audit/session-visibility.js';
import { createDorkOsToolServer } from '../index.js';
import { SessionStore } from '../../sessions/session-store.js';
import { UNKNOWN_CALLER_MESSAGE, createSessionStartHandler } from '../session-tools.js';
import { installSpinOffPort } from './session-tools-port.fixture.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

/**
 * The ladder's folder for a launch in no project (where no account rule
 * applies), or the refusal thrown: what this file asserts on.
 */
function resolveLaunchAccountRoot(
  opts: Omit<Parameters<typeof resolveLaunch>[0], 'project'> & {
    project?: Parameters<typeof resolveLaunch>[0]['project'];
  }
): string {
  const launch = resolveLaunch({ project: null, ...opts });
  if (!launch.ok) throw launch.error;
  return launch.root;
}

const AGENT_HOME = '/work/agents/scout';
const OTHER_HOME = '/work/agents/dorkbot';
const ROOMS_DIR = '/work/rooms';

interface MeshAgent {
  id: string;
  name: string;
  displayName?: string;
  projectPath: string;
}

/** The agents Mesh lists; reset to the calling agent and one other before each test. */
let meshAgents: MeshAgent[] = [];

const mesh = { listWithPaths: () => meshAgents } as unknown as MeshCore;

type Deps = AgentToolDeps & { activityService: { emit: ReturnType<typeof vi.fn> } };

function makeDeps(): Deps {
  return {
    meshCore: mesh,
    activityService: { emit: vi.fn(async () => undefined) },
  } as unknown as Deps;
}

/** The handler, called by the registered agent at {@link AGENT_HOME}. */
function asScout(deps: Deps = makeDeps()) {
  return createSessionStartHandler(deps, () => ({ agentPath: AGENT_HOME }));
}

function account(id: string, label: string | null = id.toUpperCase()): RuntimeAccount {
  return {
    runtime: 'claude-code',
    id,
    path: `/accounts/${id}`,
    canonicalPath: `/accounts/${id}`,
    label,
    color: '#123456',
    // No colour of its own: `color` above is the default for its position.
    storedColor: null,
    routable: true,
    implicit: false,
    isDefault: false,
    ledgerId: id,
  };
}

function usage(a: RuntimeAccount): AccountUsage {
  return {
    runtime: 'claude-code',
    accountId: a.id,
    path: a.path ?? `/accounts/${a.id}`,
    label: a.label,
    color: a.color,
    subscriptionType: null,
    plan: null,
    credits: null,
    spend: null,
    windows: [],
    state: 'unknown',
    limit: null,
    updatedAt: null,
  };
}

/** A usage store that knows exactly these claude-code accounts. */
function installStore(accounts: RuntimeAccount[]): void {
  setAccountUsageStore({
    listAccounts: (runtime?: string) =>
      accounts.filter((a) => runtime === undefined || a.runtime === runtime),
    usageOfAccount: (a: RuntimeAccount) => usage(a),
  } as unknown as AccountUsageStore);
}

function advise(rank: AccountAdvisor['rank']): void {
  registerAccountAdvisor('flow', { rank });
}

/** Register an advisor that marks `eligible` ids eligible and the rest not. */
function allowOnly(...eligible: string[]): void {
  advise((candidates) => ({
    accounts: candidates.map((c) => ({
      id: c.id,
      eligible: eligible.includes(c.id),
      reason: eligible.includes(c.id) ? 'ok' : 'Kept for the operator',
    })),
    recommendedId: null,
  }));
}

function payloadOf(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

const BASE = { prompt: 'Fix the flaky test', cwd: '/work/project' };

let claude: FakeAgentRuntime;
let codex: FakeAgentRuntime;
let uninstallPort: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  uninstallPort = installSpinOffPort(() => meshAgents);
  startFacts.value = { personSetStop: null, fullUnnamedAllowed: true };
  __resetAccountAdvisorForTests();
  registerTestHomes([AGENT_HOME, OTHER_HOME], { roomsDir: ROOMS_DIR });
  meshAgents = [
    {
      id: '01KSCVTAGENT00000000000001',
      name: 'scout',
      displayName: 'Scout',
      projectPath: AGENT_HOME,
    },
    {
      id: '01KDRKBTAGENT0000000000002',
      name: 'dorkbot',
      displayName: 'DorkBot',
      projectPath: OTHER_HOME,
    },
  ];
  boundaryRoots.splice(0, boundaryRoots.length, '/work');
  runtimes.clear();
  claude = new FakeAgentRuntime('claude-code');
  // The real runtimes' declared modes: the ceiling is compared on them.
  claude.getCapabilities.mockReturnValue({
    ...claude.getCapabilities(),
    supportsAccounts: true,
    permissionModes: CLAUDE_CODE_CAPABILITIES.permissionModes,
  });
  codex = new FakeAgentRuntime('codex');
  codex.getCapabilities.mockReturnValue({
    ...codex.getCapabilities(),
    permissionModes: CODEX_CAPABILITIES.permissionModes,
  });
  storedSettings.clear();
  nativeAccounts.clear();
  runtimes.set('claude-code', claude);
  runtimes.set('codex', codex);
  installStore([account('work'), account('client')]);
});

afterEach(() => {
  // Free every launch slot a test took.
  for (const [opts] of vi.mocked(dispatchMessage).mock.calls) opts.onSettled?.('ok');
  uninstallPort();
  setAccountUsageStore(undefined);
  clearTestHomes();
  vi.useRealTimers();
});

/**
 * `session_start` as the live in-session server calls it (C9b): the capability on Claude Code's
 * server over `session`, for Scout, whose token the launch minted.
 */
async function realInSessionStart(session: Record<string, unknown> & { sdkSessionId?: string }) {
  await initAgentIdentityService(createTestDb()).mint({
    agentPath: AGENT_HOME,
    displayName: 'Scout',
  });
  const deps = { ...makeDeps(), coreReach: createCoreToolReach() } as AgentToolDeps;
  (deps.meshCore as unknown as { getSubjectByPath: () => undefined }).getSubjectByPath = () =>
    undefined;
  const registry = composeRegistry([chatStartSpinOffToolsDomain], {
    logger: noopLogger,
    operatorDeps: deps,
  });
  const server = createDorkOsToolServer(
    deps,
    session as never,
    session.sdkSessionId,
    undefined,
    registry
  );
  const tools = (
    server.instance as unknown as {
      _registeredTools: Record<
        string,
        { handler: (a: unknown, e: unknown) => Promise<{ content: { text: string }[] }> }
      >;
    }
  )._registeredTools;
  return tools.session_start!.handler;
}

describe('session_start', () => {
  it('starts a session as the calling agent, with the agent-launch origin', async () => {
    const result = await asScout()(BASE);

    expect(result.isError).toBeUndefined();
    const body = payloadOf(result);
    expect(body).toMatchObject({ runtime: 'claude-code', account: null, status: 'started' });
    expect(String(body.sessionId)).toMatch(/^canon-/);

    expect(runtimeRegistry.persistSessionRuntime).toHaveBeenCalledWith(
      expect.any(String),
      'claude-code',
      { kind: 'agent-launch', launchedBy: '01KSCVTAGENT00000000000001' },
      AGENT_HOME
    );
    const sent = vi.mocked(dispatchMessage).mock.calls[0]![0];
    expect(sent.content).toBe(BASE.prompt);
    expect(sent.cwd).toBe('/work/project');
    // Through the turn port (T6): the lock is held under its run's id.
    expect(sent.clientId).toBe(`turn-port:${sent.messageId}`);
    // Omitted, the ladder decides: no hint rides the send.
    expect(sent.accountHint).toBeUndefined();
    expect(runtimeRegistry.discardSessionSettings).not.toHaveBeenCalled();
  });

  it("sends a named account's id as the launch hint, which the ladder resolves to its folder", async () => {
    allowOnly('work');
    const result = await asScout()({ ...BASE, account: 'work' });

    expect(payloadOf(result)).toMatchObject({ account: { id: 'work', label: 'WORK' } });
    const sent = vi.mocked(dispatchMessage).mock.calls[0]![0];
    expect(sent.accountHint).toBe('work');

    const runtimesConfig: UserConfig['runtimes'] = {
      ...USER_CONFIG_DEFAULTS.runtimes,
      claudeCode: {
        ...USER_CONFIG_DEFAULTS.runtimes.claudeCode,
        accounts: [{ id: 'work', path: '/accounts/work', label: 'WORK', color: null }],
      },
    };
    const config = {
      get: (<K extends keyof UserConfig>(key: K) =>
        key === 'runtimes' ? runtimesConfig : USER_CONFIG_DEFAULTS[key]) as <
        K extends keyof UserConfig,
      >(
        key: K
      ) => UserConfig[K],
    };
    expect(resolveLaunchAccountRoot({ hintId: sent.accountHint, config })).toBe('/accounts/work');
  });

  describe('refuses, and starts and writes nothing', () => {
    async function expectRefused(
      args: Parameters<ReturnType<typeof createSessionStartHandler>>[0],
      handler = asScout()
    ) {
      const result = await handler(args);
      expect(result.isError).toBe(true);
      expect(dispatchMessage).not.toHaveBeenCalled();
      expect(runtimeRegistry.persistSessionRuntime).not.toHaveBeenCalled();
      expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
      expect(claude.updateSession).not.toHaveBeenCalled();
      return payloadOf(result);
    }

    it('a model DorkOS credits do not cover, for a session that will run on them (DOR-2636)', async () => {
      credits.onCredits = true;
      try {
        expect(await expectRefused({ ...BASE, model: 'opus' })).toMatchObject({
          code: 'UNSUPPORTED_MODEL',
        });
      } finally {
        credits.onCredits = false;
      }
    });

    it('a caller with no agent identity', async () => {
      const noCaller = createSessionStartHandler(makeDeps(), () => undefined);
      expect(await expectRefused(BASE, noCaller)).toMatchObject({
        error: UNKNOWN_CALLER_MESSAGE,
        code: 'UNKNOWN_CALLER',
      });
      // The external server with no agent token passes a resolver that names nobody,
      // and a handler built with none at all refuses the same way.
      expect(await expectRefused(BASE, createSessionStartHandler(makeDeps()))).toMatchObject({
        code: 'UNKNOWN_CALLER',
      });
    });

    it('a caller Mesh has not registered', async () => {
      const stranger = createSessionStartHandler(makeDeps(), () => ({
        agentPath: '/work/agents/stranger',
      }));
      expect(await expectRefused(BASE, stranger)).toMatchObject({ code: 'UNKNOWN_CALLER' });
    });

    it('an agentPath that is another agent', async () => {
      expect(await expectRefused({ ...BASE, agentPath: OTHER_HOME })).toMatchObject({
        error: NOT_THE_CALLER_MESSAGE,
        code: 'NOT_THE_CALLER',
      });
    });

    it("another agent's home as the folder, or a folder inside it", async () => {
      for (const cwd of [OTHER_HOME, `${OTHER_HOME}/notes`]) {
        expect(await expectRefused({ ...BASE, cwd })).toMatchObject({
          error: OTHER_AGENTS_HOME_MESSAGE,
          code: 'OTHER_AGENTS_FOLDER',
        });
      }
    });

    it("a room's files as the folder, before any settings are saved", async () => {
      expect(
        await expectRefused({ ...BASE, cwd: `${ROOMS_DIR}/r1`, permissionMode: 'plan' })
      ).toMatchObject({ code: 'DESK_NOT_OWN' });
    });

    it('an account nobody registered', async () => {
      allowOnly('work', 'client');
      expect(await expectRefused({ ...BASE, account: 'ghost', model: 'm' })).toMatchObject({
        error: 'No Claude account with id ghost is registered.',
      });
    });

    it('an account on a runtime that has none', async () => {
      allowOnly('work');
      expect(await expectRefused({ ...BASE, runtime: 'codex', account: 'work' })).toMatchObject({
        code: 'ACCOUNT_NOT_SUPPORTED',
      });
    });

    it('a folder outside the boundary', async () => {
      expect(await expectRefused({ ...BASE, cwd: '/etc' })).toMatchObject({
        code: 'OUTSIDE_BOUNDARY',
      });
    });

    it('a relative folder', async () => {
      expect(await expectRefused({ ...BASE, cwd: 'work/project' })).toMatchObject({
        code: 'INVALID_CWD',
      });
    });

    it('a runtime that is not registered', async () => {
      expect(await expectRefused({ ...BASE, runtime: 'nope' })).toMatchObject({
        code: 'UNKNOWN_RUNTIME',
      });
    });

    it('an account the advisor marks ineligible, with its reason', async () => {
      allowOnly('work');
      expect(await expectRefused({ ...BASE, account: 'client' })).toMatchObject({
        error: 'Kept for the operator',
      });
    });

    it('an account, when the advisor throws', async () => {
      advise(() => {
        throw new Error('boom');
      });
      expect(await expectRefused({ ...BASE, account: 'work' })).toMatchObject({
        error: ADVISOR_FAILED_REASON,
      });
    });

    it('an account, when the advisor takes too long', async () => {
      vi.useFakeTimers();
      advise(() => new Promise(() => {}));
      const pending = asScout()({ ...BASE, account: 'work' });
      await vi.advanceTimersByTimeAsync(ADVISOR_TIMEOUT_MS);
      const result = await pending;
      expect(payloadOf(result)).toMatchObject({ error: ADVISOR_FAILED_REASON });
      expect(dispatchMessage).not.toHaveBeenCalled();
    });

    it('the main sign-in, when no advisor is registered (DOR-5033)', async () => {
      installStore([account('work'), { ...account('main-row'), isDefault: true }]);
      expect(await expectRefused({ ...BASE, account: 'main-row' })).toMatchObject({
        code: 'ACCOUNT_REFUSED',
        error: 'Agents can’t pick the main sign-in. Name another account.',
      });
      // `default` names the same row, and is refused the same way.
      expect(await expectRefused({ ...BASE, account: 'default' })).toMatchObject({
        error: 'Agents can’t pick the main sign-in. Name another account.',
      });
    });

    it('an account no person let agents pick, when no advisor is registered', async () => {
      expect(await expectRefused({ ...BASE, account: 'client' })).toMatchObject({
        code: 'ACCOUNT_REFUSED',
        error: 'A person hasn’t let agents pick this account. Ask them in Settings.',
      });
    });

    it('an account a person kept agents off, when no advisor is registered', async () => {
      installStore([
        account('work'),
        { ...account('client'), agentsMayPick: true, noAutoMove: true },
      ]);
      expect(await expectRefused({ ...BASE, account: 'client' })).toMatchObject({
        code: 'ACCOUNT_REFUSED',
        error: 'A person kept agents off this account.',
      });
    });
  });

  describe("refuses a folder that is another agent's", () => {
    async function expectOtherAgentsFolder(cwd: string) {
      const result = await asScout()({ ...BASE, cwd });
      expect(payloadOf(result)).toMatchObject({ code: 'OTHER_AGENTS_FOLDER' });
      expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
      expect(dispatchMessage).not.toHaveBeenCalled();
    }

    it("another agent's managed workspace", async () => {
      // Outside every home by path; only the home resolver knows whose it is.
      const workspace = '/work/workspaces/dorkbot-fix';
      registerTestHomes([AGENT_HOME, OTHER_HOME], {
        roomsDir: ROOMS_DIR,
        managed: { [workspace]: OTHER_HOME },
      });
      await expectOtherAgentsFolder(workspace);
    });

    it("another agent's home nested inside the caller's own", async () => {
      const nested = `${AGENT_HOME}/vendor/helper`;
      registerTestHomes([AGENT_HOME, OTHER_HOME, nested], { roomsDir: ROOMS_DIR });
      meshAgents.push({ id: 'a3', name: 'helper', projectPath: nested });
      // Both homes contain the folder; the innermost one owns it.
      await expectOtherAgentsFolder(`${nested}/src`);
      // And the caller's own folders around it are still the caller's.
      expect((await asScout()({ ...BASE, cwd: `${AGENT_HOME}/vendor` })).isError).toBeUndefined();
    });

    it('a home Mesh lists through a symlink, reached by its real path', async () => {
      const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-')));
      try {
        fs.mkdirSync(path.join(base, 'real', 'other', 'sub'), { recursive: true });
        fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link'));
        boundaryRoots.push(base);
        meshAgents.push({
          id: 'a4',
          name: 'linked',
          projectPath: path.join(base, 'link', 'other'),
        });
        // The boundary check hands `cwd` back real-pathed, as production's does.
        await expectOtherAgentsFolder(path.join(base, 'real', 'other', 'sub'));
      } finally {
        fs.rmSync(base, { recursive: true, force: true });
      }
    });
  });

  describe('on the external /mcp server', () => {
    /** Call the capability as the external server does (C9b). */
    function externalHandler(identity?: AgentIdentity) {
      const operatorDeps = { ...makeDeps(), coreReach: createCoreToolReach() } as AgentToolDeps;
      const registry = composeRegistry([chatStartSpinOffToolsDomain], {
        logger: noopLogger,
        operatorDeps,
      });
      return (args: typeof BASE) =>
        invokeCapabilityAsMcpResult(registry, 'chat.start_spin_off', args, {
          ...(identity ? { identity } : {}),
          mcpServer: 'external',
        }) as Promise<{ isError?: boolean; content: { text: string }[] }>;
    }

    const scout: AgentIdentity = {
      agentPath: AGENT_HOME,
      displayName: 'Scout',
      createdAt: '2026-09-27T00:00:00.000Z',
    };

    it('starts a session as the agent the request token names', async () => {
      const result = await externalHandler(scout)(BASE);
      expect(result.isError).toBeUndefined();
      expect(vi.mocked(dispatchMessage).mock.calls[0]![0]).toBeDefined();
      expect(runtimeRegistry.persistSessionRuntime).toHaveBeenCalledWith(
        expect.any(String),
        'claude-code',
        { kind: 'agent-launch', launchedBy: '01KSCVTAGENT00000000000001' },
        AGENT_HOME
      );
    });

    it('refuses a revoked or expired identity, and a request with none', async () => {
      for (const identity of [
        { ...scout, inactive: 'revoked' as const },
        { ...scout, inactive: 'expired' as const },
      ]) {
        // The registry turns an inactive identity away at the gate, before the handler (C9b).
        expect(payloadOf(await externalHandler(identity)(BASE))).toMatchObject({
          status: 'denied',
        });
      }
      expect(payloadOf(await externalHandler(undefined)(BASE))).toMatchObject({
        code: 'UNKNOWN_CALLER',
      });
      expect(dispatchMessage).not.toHaveBeenCalled();
    });
  });

  it.each(['home', 'managed-worktree'] as const)(
    'keeps actual own session_start identity through the SDK post gate from %s',
    async (place) => {
      const worktree = '/work/checkouts/scout-recovery';
      registerTestHomes([AGENT_HOME, OTHER_HOME], {
        roomsDir: ROOMS_DIR,
        managed: { [worktree]: AGENT_HOME },
      });
      const identities = initAgentIdentityService(createTestDb());
      await identities.mint({ agentPath: AGENT_HOME, displayName: 'Scout' });
      try {
        const result = await createSessionStartHandler(makeDeps(), () => ({
          runtime: 'claude-code',
          agentPath: AGENT_HOME,
          sessionId: 'parent-seat',
        }))({
          ...BASE,
          cwd: place === 'home' ? AGENT_HOME : worktree,
        });
        expect(result.isError).toBeUndefined();
        const child = vi.mocked(dispatchMessage).mock.calls.at(-1)![0];
        expect(child.forAgent).toBe(AGENT_HOME);
        const resolver = createInSessionContextResolver(resolveAgentHome(child.forAgent));
        expect(await resolver()).toMatchObject({ identity: { agentPath: AGENT_HOME } });
        const session = {
          cwd: child.cwd,
          permissionMode: 'default' as const,
          unattended: true,
          turnPermissionCeiling: 'runtime-default' as const,
          pendingInteractions: new Map(),
          eventQueue: [],
        };
        const gate = createCanUseTool(session, { debug() {}, info() {} }, undefined, resolver);
        await expect(
          gate(
            'mcp__dorkos__post_to_room',
            { roomId: 'parent-room', text: 'done' },
            {
              signal: new AbortController().signal,
              toolUseID: 'own-child-post',
              mcpServer: { name: 'dorkos', source: 'sdk' },
            }
          )
        ).resolves.toMatchObject({ behavior: 'allow' });
        expect(session.pendingInteractions.size).toBe(0);
        expect(session.turnPermissionCeiling).toBe('runtime-default');
        const anonymousGate = createCanUseTool(
          session,
          { debug() {}, info() {} },
          undefined,
          async () => undefined
        );
        await expect(
          anonymousGate(
            'mcp__dorkos__post_to_room',
            { roomId: 'parent-room', text: 'done' },
            {
              signal: new AbortController().signal,
              toolUseID: 'anonymous-post',
              mcpServer: { name: 'dorkos', source: 'sdk' },
            }
          )
        ).resolves.toMatchObject({ behavior: 'deny' });
      } finally {
        resetAgentIdentityService();
      }
    }
  );

  it('starts in its own home, and accepts its own agentPath', async () => {
    const result = await asScout()({ ...BASE, cwd: AGENT_HOME, agentPath: AGENT_HOME });
    expect(result.isError).toBeUndefined();
  });

  it('starts on a named account with no advisor registered, by core’s own rule (DOR-5033)', async () => {
    installStore([account('work'), { ...account('client'), agentsMayPick: true }]);
    const result = await asScout()({ ...BASE, account: 'client' });
    expect(payloadOf(result)).toMatchObject({ account: { id: 'client', label: 'CLIENT' } });
    expect(vi.mocked(dispatchMessage).mock.calls[0]![0].accountHint).toBe('client');
  });

  it('still starts a session with no account when no advisor is registered', async () => {
    const result = await asScout()(BASE);
    expect(result.isError).toBeUndefined();
    expect(dispatchMessage).toHaveBeenCalledTimes(1);
  });

  it('accepts `default` on a runtime with no accounts, and sends no hint', async () => {
    const result = await asScout()({ ...BASE, runtime: 'codex', account: 'default' });
    expect(payloadOf(result)).toMatchObject({ runtime: 'codex', account: null });
    expect(vi.mocked(dispatchMessage).mock.calls[0]![0].accountHint).toBeUndefined();
  });

  it('writes the granted mode on the settings row with the model and effort, before the send', async () => {
    await asScout()({ ...BASE, permissionMode: 'plan', model: 'claude-opus', effort: 'high' });
    const save = vi.mocked(runtimeRegistry.saveSessionSettings);
    const [sessionId, settings] = save.mock.calls[0]!;
    expect(settings).toEqual({ permissionMode: 'plan', model: 'claude-opus', effort: 'high' });
    expect(vi.mocked(dispatchMessage).mock.calls[0]![0].sessionId).toBe(sessionId);
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(dispatchMessage).mock.invocationCallOrder[0]!
    );
    // Only the row: no runtime is handed an in-memory session for the new id.
    expect(claude.updateSession).not.toHaveBeenCalled();
  });

  it('writes the granted mode even when none was asked for, so the row never seeds another', async () => {
    await asScout()({ ...BASE, model: 'claude-opus' });
    expect(vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]![1]).toEqual({
      model: 'claude-opus',
      permissionMode: 'default',
    });
  });

  describe('removes the settings row of a launch that did not start', () => {
    it('returns the plain capacity refusal rather than throwing, and removes the unstarted row', async () => {
      vi.mocked(dispatchMessage).mockRejectedValueOnce(new SessionCapacityError(50));
      const result = await asScout()({ ...BASE, model: 'claude-opus' });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        code: 'session_capacity_reached',
        error: 'All 50 chats are busy. Wait for one to finish, then try again.',
      });
      const [sessionId] = vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]!;
      expect(runtimeRegistry.discardSessionSettings).toHaveBeenCalledWith(sessionId);
    });

    it('when the launch throws', async () => {
      vi.mocked(dispatchMessage).mockRejectedValueOnce(new Error('spawn failed'));
      await expect(asScout()({ ...BASE, model: 'claude-opus' })).rejects.toThrow('spawn failed');
      const [sessionId] = vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]!;
      expect(runtimeRegistry.discardSessionSettings).toHaveBeenCalledWith(sessionId);
    });

    it('when the dispatcher does not take the launch', async () => {
      vi.mocked(dispatchMessage).mockResolvedValueOnce({
        accepted: false,
        outcome: { kind: 'started', messageId: 'm' },
        queued: false,
        queuePosition: 0,
      } as never);
      await expect(asScout()(BASE)).rejects.toThrow(/did not take a run/u);
      const [sessionId] = vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]!;
      expect(runtimeRegistry.discardSessionSettings).toHaveBeenCalledWith(sessionId);
    });
  });

  it(`makes the ${AGENT_LAUNCH_MAX_LIVE + 1}th live launch wait for a slot, with its place, and starts it once one settles`, async () => {
    // Purpose: fails if a full machine refuses a spin-off again (LAUNCH_CAP_FULL, T6).
    const handler = asScout();
    for (let i = 0; i < AGENT_LAUNCH_MAX_LIVE; i++) {
      expect((await handler(BASE)).isError).toBeUndefined();
    }
    const waiting = await handler({ ...BASE, model: 'claude-opus' });
    expect(waiting.isError).toBeUndefined();
    expect(payloadOf(waiting)).toMatchObject({
      status: 'waiting',
      waiting: { reason: 'machine_full', place: 1 },
    });
    expect(dispatchMessage).toHaveBeenCalledTimes(AGENT_LAUNCH_MAX_LIVE);
    // Its chat is kept: it starts by itself once a slot frees.
    expect(runtimeRegistry.discardSessionSettings).not.toHaveBeenCalled();
    vi.mocked(dispatchMessage).mock.calls[0]![0].onSettled?.('ok');
    await getRunRecord()!.worker.runOnce();
    await vi.waitFor(() =>
      expect(dispatchMessage).toHaveBeenCalledTimes(AGENT_LAUNCH_MAX_LIVE + 1)
    );
  });

  describe('the chat title and link (DOR-2824)', () => {
    it('names the chat with the title the agent gave and hands back a ready link', async () => {
      const deps = makeDeps();
      const result = await asScout(deps)({
        ...BASE,
        title: 'Rooms: always answer people',
        reason: 'Make every room reply to a person, then report back.',
      });

      const body = payloadOf(result);
      expect(body.title).toBe('Rooms: always answer people');
      expect(body.link).toBe(`[Rooms: always answer people](/r/dork:chat:${body.sessionId})`);
      // Its reference too, the target of a `/r/` link (DOR-5046).
      expect(body.ref).toBe(`dork:chat:${body.sessionId}`);
      expect(claude.renameSession).toHaveBeenCalledWith(
        body.sessionId,
        'Rooms: always answer people',
        '/work/project'
      );
      expect(deps.activityService.emit.mock.calls[0]![0]).toMatchObject({
        resourceLabel: 'Rooms: always answer people',
        summary: 'Started "Rooms: always answer people" in /work/project',
      });
    });

    it('tries the rename again once the first turn settles when the transcript was not there yet', async () => {
      claude.renameSession.mockRejectedValue(new Error('Session not found'));
      const result = await asScout()({ ...BASE, title: 'Fix the flaky test' });
      expect(result.isError).toBeUndefined();
      // Let the first refusal land before the turn settles.
      await new Promise((resolve) => setImmediate(resolve));
      claude.renameSession.mockResolvedValue(undefined);

      vi.mocked(dispatchMessage).mock.calls.at(-1)![0].onSettled?.('ok');
      await new Promise((resolve) => setImmediate(resolve));

      expect(claude.renameSession).toHaveBeenCalledTimes(2);
    });
  });

  describe('the Activity entry', () => {
    it('names the calling agent, the account and the folder', async () => {
      allowOnly('work');
      const deps = makeDeps();
      await asScout(deps)({ ...BASE, account: 'work' });
      expect(deps.activityService.emit).toHaveBeenCalledTimes(1);
      expect(deps.activityService.emit.mock.calls[0]![0]).toMatchObject({
        actorType: 'agent',
        actorLabel: 'Scout',
        actorId: AGENT_HOME,
        category: 'agent',
        eventType: 'agent.session_started',
        summary: 'Started "Started by Scout" in /work/project on the account WORK',
        metadata: {
          cwd: '/work/project',
          runtime: 'claude-code',
          account: 'work',
          permissionMode: 'default',
        },
      });
    });
  });
});

describe('session_start records who started the new session (spec flow-multiproject §7.7)', () => {
  let store: SessionStartedByStore;

  /** The handler, called by Scout from inside the chat `parentId`. */
  const fromChat = (parentId: string) =>
    createSessionStartHandler(makeDeps(), () => ({
      runtime: 'claude-code',
      agentPath: AGENT_HOME,
      sessionId: parentId,
    }));

  beforeEach(() => {
    store = new SessionStartedByStore(createTestDb());
    setSessionStartedByStore(store);
    setStartWorkService(
      new StartWorkService({
        store,
        projects: { rootWithin: vi.fn(), listForExtension: vi.fn(), list: vi.fn() },
        extensionName: (id) => (id === 'flow' ? 'Flow' : id),
        runningSessionIds: () => [],
      })
    );
  });

  afterEach(() => {
    setStartWorkService(undefined);
    setSessionStartedByStore(undefined);
  });

  it('records the calling session and the reason, under the id the runtime settled on', async () => {
    const result = await fromChat('parent-chat')({ ...BASE, reason: 'Split off the tests' });
    const { sessionId } = payloadOf(result) as { sessionId: string };

    expect(store.get(sessionId)).toMatchObject({
      kind: 'chat',
      extensionId: null,
      startedBySessionId: 'parent-chat',
      originExtensionId: null,
      reason: 'Split off the tests',
    });
    expect(store.get(sessionId.replace(/^canon-/, ''))).toBeNull();
  });

  it('does not carry a parent chat’s one-session credits choice into a spin-off', async () => {
    nativeAccounts.set('credits-parent', creditsClaudeRoot());
    const result = await fromChat('credits-parent')(BASE);
    expect(result.isError).toBeUndefined();
    const launched = vi.mocked(dispatchMessage).mock.calls.at(-1)![0];
    expect(launched.sessionId).not.toBe('credits-parent');
    expect(launched.accountHint).toBeUndefined();
    expect(payloadOf(result).account).toBeNull();
  });

  describe('the scheduled thing behind the starting chat (DOR-3703, ME)', () => {
    /** A task store that knows one chat as a run's. */
    const withRun = () =>
      ({
        ...makeDeps(),
        taskStore: {
          resolveTaskOrigins: (ids: string[]) =>
            new Map(ids.filter((id) => id === 'run-chat').map((id) => [id, {}])),
        },
      }) as unknown as Deps;

    it('stamps a spin-off started from a run, on its own row', async () => {
      const handler = createSessionStartHandler(withRun(), () => ({
        runtime: 'claude-code',
        agentPath: AGENT_HOME,
        sessionId: 'run-chat',
      }));
      const { sessionId } = payloadOf(await handler(BASE)) as { sessionId: string };
      expect(store.get(sessionId)?.scheduledOrigin).toBe('run');
    });

    it('[SEC PR, fixed MUST-G] a chat the work queue starts counts as scheduled, whoever queued it', async () => {
      const handler = createSessionStartHandler(withRun(), queuedChatCaller(AGENT_HOME));
      const { sessionId } = payloadOf(await handler(BASE)) as { sessionId: string };
      expect(store.get(sessionId)).toMatchObject({
        kind: 'chat',
        startedBySessionId: null,
        originExtensionId: null,
        reportBack: false,
        scheduledOrigin: 'run',
      });
    });

    it('carries a queued Careful requester’s durable marks and level into the launched turn', async () => {
      const bound = { asks: 'always', reach: 'everything', outsider: true } as const;
      const handler = createSessionStartHandler(withRun(), queuedChatCaller(AGENT_HOME, bound));
      await handler(BASE);
      expect(vi.mocked(dispatchMessage).mock.calls[0]![0].permissionCeiling).toEqual(bound);
    });

    it('asks what a started chat was when its own row holds no stamp, on a carry-over', () => {
      store.insert({
        sessionId: 'old-spin',
        kind: 'chat',
        extensionId: null,
        startedBySessionId: 'run-chat',
        originExtensionId: null,
        reason: null,
        createdAt: new Date().toISOString(),
      });
      const service = new StartWorkService({
        store,
        projects: { rootWithin: vi.fn(), listForExtension: vi.fn(), list: vi.fn() },
        extensionName: (id) => id,
        runningSessionIds: () => [],
        taskStore: () =>
          ({
            resolveTaskOrigins: (ids: string[]) =>
              new Map(ids.filter((id) => id === 'run-chat').map((id) => [id, {}])),
          }) as never,
      });
      service.reserveFromChat({ sessionId: 'moved-old', parentSessionId: 'old-spin', carry: true });
      expect(store.get('moved-old')?.scheduledOrigin).toBe('run');
    });

    it('keeps the stamp when a chat is carried to another account', () => {
      store.insert({
        sessionId: 'spin',
        kind: 'chat',
        extensionId: null,
        startedBySessionId: 'run-chat',
        originExtensionId: null,
        reason: null,
        scheduledOrigin: 'heartbeat',
        createdAt: new Date().toISOString(),
      });
      const service = new StartWorkService({
        store,
        projects: { rootWithin: vi.fn(), listForExtension: vi.fn(), list: vi.fn() },
        extensionName: (id) => id,
        runningSessionIds: () => [],
      });
      service.reserveFromChat({ sessionId: 'moved', parentSessionId: 'spin', carry: true });
      expect(store.get('moved')?.scheduledOrigin).toBe('heartbeat');
    });
  });

  /** A chat service whose parent chats can, or cannot, take chat messages. */
  function wireChats(canReceive: boolean): void {
    setChatMessageService({
      canReceive: async () => canReceive,
      beginStart: async (_c: unknown, _s: string, prompt: string) => ({
        id: 'cm',
        content: prompt,
      }),
      settleStart: () => {},
    } as never);
  }
  afterEach(() => setChatMessageService(undefined));

  describe('first-turn watchdog (DOR-3351)', () => {
    let stop: () => void;
    let send: Mock<ChatReportBackDeps['service']['send']>;
    const children: string[] = [];

    beforeEach(() => {
      vi.useFakeTimers();
      wireChats(true);
      send = vi
        .fn<ChatReportBackDeps['service']['send']>()
        .mockResolvedValue({ messageId: 'report', chatId: 'parent-chat', status: 'queued' });
      const reports = new ChatReportBack({
        service: { send },
        store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
        reportTargetOf: (id) => {
          const row = store.get(id);
          return row?.reportBack && row.startedBySessionId
            ? { parentSessionId: row.startedBySessionId }
            : null;
        },
        agentPathOf: async (id) => getSpinOffStartup()?.agentPathOf(id) ?? null,
        holdsBackgroundWork: async () => false,
        statusOf: () => null,
        history: async () => [],
      });
      stop = wireSpinOffStartup(reports);
    });
    afterEach(async () => {
      stop();
      const { disposeProjector } = await vi.importActual<
        typeof import('../../../../session/session-state-projector.js')
      >('../../../../session/session-state-projector.js');
      for (const id of children.splice(0)) disposeProjector(id);
    });

    it('reports an accepted launch that never opens its first turn to its real starter', async () => {
      const { sessionId } = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
      vi.mocked(dispatchMessage)
        .mock.calls.at(-1)![0]
        .onSettled?.('failed', 'The account cannot start another turn.');
      await vi.advanceTimersByTimeAsync(SPIN_OFF_START_TIMEOUT_MS - 1);
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId, agentPath: AGENT_HOME }),
        expect.objectContaining({
          to: 'parent-chat',
          summary: 'Failed: never started',
          message: 'Failed: never started.\n\nThe account cannot start another turn.',
        }),
        'report'
      );
      expect(getSpinOffStartup()?.failureOf(sessionId)).toBe(
        'The account cannot start another turn.'
      );
    });

    it('clears the watchdog on a real first turn, even if it ends before five minutes', async () => {
      const { sessionId } = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
      const { getOrCreateProjector } = await vi.importActual<
        typeof import('../../../../session/session-state-projector.js')
      >('../../../../session/session-state-projector.js');
      const projector = getOrCreateProjector(sessionId);
      children.push(sessionId);
      projector.ingest({ type: 'turn_start' });
      const answered = watchNotStarted(
        (async function* () {
          yield { type: 'text_delta' as const, data: { text: 'Done.' } };
        })(),
        () => getSpinOffStartup()?.started(sessionId)
      );
      for await (const _event of answered.stream) {
        /* drain real output watcher */
      }
      projector.ingest({ type: 'turn_end' });
      await vi.advanceTimersByTimeAsync(SPIN_OFF_START_TIMEOUT_MS);
      expect(send).not.toHaveBeenCalled();
      expect(getSpinOffStartup()?.failureOf(sessionId)).toBeNull();
    });
  });

  it('promises no reports to a parent that cannot take chat messages (a room, a run)', async () => {
    wireChats(false);
    const result = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
    expect(store.get(result.sessionId)?.reportBack).toBe(false);
    const seed = vi.mocked(dispatchMessage).mock.calls.at(-1)![0].seedContext as string;
    expect(seed).toContain('does not hear from you on its own');
    // Nor points it at chat_send, which that parent refuses (2026-10-12).
    expect(seed).not.toContain('chat_send to parent-chat');
    expect(seed).toContain('post_to_room');
  });

  it('promises reports to a parent that is a room’s seat, and keeps it off chat_send (DOR-3488)', async () => {
    wireChats(false);
    setRoomSeatReports({
      seatOf: (id: string) => (id === 'parent-chat' ? { roomId: 'r', authorId: 'a' } : null),
      holdsSeat: (id: string) => id === 'parent-chat',
      deliver: () => true,
    });
    try {
      const result = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
      expect(store.get(result.sessionId)?.reportBack).toBe(true);
      const seed = vi.mocked(dispatchMessage).mock.calls.at(-1)![0].seedContext as string;
      expect(seed).toContain('goes back to that chat on its own');
      expect(seed).not.toContain('chat_send to parent-chat');
      // A plain chat that is no seat and takes no messages still gets none.
      const run = payloadOf(await fromChat('a-scheduled-run')(BASE)) as { sessionId: string };
      expect(store.get(run.sessionId)?.reportBack).toBe(false);
    } finally {
      setRoomSeatReports(undefined);
    }
  });

  // DOR-3753: a seat's old session, reopened after the seat moved, holds no seat now. A spin-off
  // started from it now is after the move, so its reports come into that chat as chat messages,
  // which the chat service answers for (`takesReportsAsChat`); the seat itself takes them only
  // through the room.
  it('promises reports to a reopened chat whose room seat moved on, as to any chat (DOR-3753)', async () => {
    wireChats(true);
    setRoomSeatReports({
      seatOf: () => ({ roomId: 'r', authorId: 'a' }),
      holdsSeat: (id: string) => id === 'parent-chat',
      deliver: () => true,
    });
    try {
      const former = payloadOf(await fromChat('former-seat')(BASE)) as { sessionId: string };
      expect(store.get(former.sessionId)?.reportBack).toBe(true);
      const seed = vi.mocked(dispatchMessage).mock.calls.at(-1)![0].seedContext as string;
      expect(seed).toContain('goes back to that chat on its own');
      wireChats(false); // The seat's current chat takes reports only through the room.
      const current = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
      expect(store.get(current.sessionId)?.reportBack).toBe(true);
    } finally {
      setRoomSeatReports(undefined);
    }
  });

  it('reports back by default, and not when told reportBack off (spec spin-off-chats §5)', async () => {
    wireChats(true);
    const on = payloadOf(await fromChat('parent-chat')(BASE)) as { sessionId: string };
    expect(store.get(on.sessionId)?.reportBack).toBe(true);
    const off = payloadOf(await fromChat('parent-chat')({ ...BASE, reportBack: 'off' })) as {
      sessionId: string;
    };
    expect(store.get(off.sessionId)?.reportBack).toBe(false);
  });

  it('inherits the calling chat’s extension, and counts against its limits', async () => {
    store.insert({
      sessionId: 'flow-chat',
      kind: 'extension',
      extensionId: 'flow',
      startedBySessionId: null,
      originExtensionId: 'flow',
      reason: '12 new ideas were waiting to be sorted',
      createdAt: new Date().toISOString(),
    });
    const first = await fromChat('flow-chat')(BASE);
    const { sessionId } = payloadOf(first) as { sessionId: string };
    expect(store.get(sessionId)).toMatchObject({
      startedBySessionId: 'flow-chat',
      originExtensionId: 'flow',
    });
    expect(store.countSince('flow', '1970-01-01T00:00:00.000Z')).toBe(2);
  });

  it('refuses a start past the extension’s limits, and starts and writes nothing', async () => {
    const now = new Date().toISOString();
    for (let i = 0; i < 10; i++) {
      store.insert({
        sessionId: `flow-chat-${i}`,
        kind: 'extension',
        extensionId: 'flow',
        startedBySessionId: null,
        originExtensionId: 'flow',
        reason: 'r',
        createdAt: now,
      });
    }
    const result = await fromChat('flow-chat-0')(BASE);

    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toEqual({
      error: 'Flow has started a lot of chats in the last hour. Try again later.',
      code: 'START_LIMIT',
    });
    expect(dispatchMessage).not.toHaveBeenCalled();
    expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
    expect(store.countSince('flow', '1970-01-01T00:00:00.000Z')).toBe(10);
  });

  it('forgets the start when the launch does not go through', async () => {
    vi.mocked(dispatchMessage).mockRejectedValueOnce(new Error('spawn failed'));
    await expect(fromChat('parent-chat')(BASE)).rejects.toThrow('spawn failed');
    const minted = vi.mocked(dispatchMessage).mock.calls[0]![0].sessionId;
    expect(store.get(minted)).toBeNull();
  });

  it('records the calling chat and inherits its extension through the REAL in-session tool set', async () => {
    // Every other case here hands the handler its caller. This drives what a
    // live session drives (`createDorkOsToolServer` → the capability, C9b)
    // with only a session, so the resolver in `mcp-tools/index.ts` is what
    // names the calling chat.
    store.insert({
      sessionId: 'flow-chat',
      kind: 'extension',
      extensionId: 'flow',
      startedBySessionId: null,
      originExtensionId: 'flow',
      reason: '12 new ideas were waiting to be sorted',
      createdAt: new Date().toISOString(),
    });
    const sessionStart = {
      handler: await realInSessionStart({
        eventQueue: [],
        cwd: AGENT_HOME,
        sdkSessionId: 'flow-chat',
      }),
    };

    const result = await sessionStart.handler({ ...BASE, reason: 'Split off the tests' }, {});
    const { sessionId } = payloadOf(result) as { sessionId: string };

    expect(store.get(sessionId)).toMatchObject({
      kind: 'chat',
      startedBySessionId: 'flow-chat',
      originExtensionId: 'flow',
      reason: 'Split off the tests',
    });
  });
});

describe("session_start runs at the calling chat's level or lower (spec inherited-start-permission)", () => {
  /** The handler, called by Scout from inside a chat whose live mode is `mode`. */
  const fromChatAt = (mode: string | undefined, sessionId = 'parent-chat') =>
    createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId,
      runtime: 'claude-code',
      ...(mode !== undefined ? { permissionMode: mode } : {}),
    }));

  /** The mode written on the new session's settings row. */
  const savedMode = () =>
    vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]![1].permissionMode;

  async function expectRefused(
    handler: ReturnType<typeof createSessionStartHandler>,
    args: Parameters<ReturnType<typeof createSessionStartHandler>>[0]
  ) {
    const result = await handler(args);
    expect(result.isError).toBe(true);
    expect(dispatchMessage).not.toHaveBeenCalled();
    expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
    return payloadOf(result);
  }

  it('grants a chat at Bypass permissions a new chat at Bypass permissions', async () => {
    const result = await fromChatAt('bypassPermissions')({
      ...BASE,
      permissionMode: 'bypassPermissions',
    });
    expect(result.isError).toBeUndefined();
    expect(savedMode()).toBe('bypassPermissions');
    expect(payloadOf(result).permission).toEqual({
      mode: 'bypassPermissions',
      label: 'Bypass permissions',
      callerMode: 'bypassPermissions',
      sameAsCaller: true,
    });
  });

  it('gives a chat its own level when no mode is asked for', async () => {
    const result = await fromChatAt('acceptEdits')(BASE);
    expect(result.isError).toBeUndefined();
    expect(savedMode()).toBe('acceptEdits');
    expect(payloadOf(result).permission).toMatchObject({
      mode: 'acceptEdits',
      callerMode: 'acceptEdits',
      sameAsCaller: true,
    });
  });

  it('gives a chat at Full autonomy its own level when no mode is asked for (DOR-3147)', async () => {
    const result = await fromChatAt('bypassPermissions')(BASE);
    expect(result.isError).toBeUndefined();
    expect(savedMode()).toBe('bypassPermissions');
    expect(payloadOf(result).permission).toEqual({
      mode: 'bypassPermissions',
      label: 'Bypass permissions',
      callerMode: 'bypassPermissions',
      sameAsCaller: true,
    });
  });

  it('still needs Full named when the call raises a card, or the agent is held', async () => {
    startFacts.value = { personSetStop: null, fullUnnamedAllowed: false };
    const body = await expectRefused(fromChatAt('bypassPermissions'), BASE);
    expect(body).toMatchObject({ code: 'NAME_FULL_AUTONOMY' });
  });

  it('caps an unnamed start at what a person set for the agent', async () => {
    startFacts.value = { personSetStop: 'act', fullUnnamedAllowed: true };
    const result = await fromChatAt('bypassPermissions')(BASE);
    expect(result.isError).toBeUndefined();
    expect(savedMode()).toBe('acceptEdits');
  });

  it('refuses a mode above the calling chat, naming both levels, and writes nothing', async () => {
    const body = await expectRefused(fromChatAt('acceptEdits'), {
      ...BASE,
      permissionMode: 'bypassPermissions',
    });
    expect(body).toEqual({
      error:
        'This chat runs at Accept edits, so it cannot start a chat at Bypass permissions. ' +
        'Ask for Accept edits or lower.',
      code: 'ABOVE_YOUR_LEVEL',
    });
  });

  it('grants a mode at or below the calling chat, and says whether it was the same', async () => {
    const cases: Array<[PermissionMode, boolean]> = [
      ['acceptEdits', true],
      ['default', false],
      ['plan', false],
    ];
    for (const [mode, same] of cases) {
      vi.mocked(runtimeRegistry.saveSessionSettings).mockClear();
      const result = await fromChatAt('acceptEdits')({ ...BASE, permissionMode: mode });
      expect(result.isError).toBeUndefined();
      expect(savedMode()).toBe(mode);
      expect(payloadOf(result).permission).toMatchObject({
        mode,
        callerMode: 'acceptEdits',
        sameAsCaller: same,
      });
    }
  });

  describe('Auto', () => {
    // Auto declares the same asking and reach as Accept edits, but a classifier
    // approves commands that Accept edits asks a person about.
    it('is refused under a chat at Accept edits', async () => {
      expect(
        await expectRefused(fromChatAt('acceptEdits'), { ...BASE, permissionMode: 'auto' })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    });

    it('is granted under a chat at Auto, or one that never asks', async () => {
      for (const caller of ['auto', 'bypassPermissions']) {
        vi.mocked(runtimeRegistry.saveSessionSettings).mockClear();
        const result = await fromChatAt(caller)({ ...BASE, permissionMode: 'auto' });
        expect(result.isError).toBeUndefined();
        expect(savedMode()).toBe('auto');
      }
    });

    it('is what a chat at Auto passes on by default', async () => {
      const result = await fromChatAt('auto')(BASE);
      expect(payloadOf(result).permission).toMatchObject({ mode: 'auto', sameAsCaller: true });
    });
  });

  it('refuses a mode the target runtime does not declare', async () => {
    // `plan` is a name the input schema knows and Codex does not offer.
    const body = await expectRefused(fromChatAt('bypassPermissions'), {
      ...BASE,
      runtime: 'codex',
      permissionMode: 'plan',
    });
    expect(body).toMatchObject({ code: 'UNKNOWN_PERMISSION_MODE' });
    // The agent reads which modes it can name instead (DOR-4447).
    expect(body.error).toMatch(
      /^The codex runtime has no permission mode called plan\. It supports: .+\.$/
    );
    expect(body.error).not.toMatch(/It supports: .*\bplan\b/);
  });

  it('holds a chat SET to Never ask whose turn runs at Plan to chats that cannot ask', async () => {
    const handler = createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId: 'parent-chat',
      runtime: 'claude-code',
      permissionMode: 'plan',
      neverAsks: true,
    }));
    await expectRefused(handler, { ...BASE, permissionMode: 'plan' });
  });

  it('refuses Never ask by name: only a person picks it (DOR-2838)', async () => {
    const body = await expectRefused(fromChatAt('bypassPermissions'), {
      ...BASE,
      permissionMode: 'dontAsk',
    });
    expect(body).toMatchObject({ code: 'PERSON_ONLY_MODE' });
  });

  describe('the ceiling', () => {
    it('is the live mode, not the stored row, when the two disagree', async () => {
      // The row says Bypass, the turn runs at Accept edits (lowered, or a
      // scheduled run below its row): the live mode is the truth.
      storedSettings.set('parent-chat', { permissionMode: 'bypassPermissions' });
      const body = await expectRefused(fromChatAt('acceptEdits'), {
        ...BASE,
        permissionMode: 'bypassPermissions',
      });
      expect(body).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    });

    it('falls back to the stored row when the live session has no mode', async () => {
      storedSettings.set('parent-chat', { permissionMode: 'acceptEdits' });
      const result = await fromChatAt(undefined)(BASE);
      expect(savedMode()).toBe('acceptEdits');
      expect(payloadOf(result).permission).toMatchObject({ callerMode: 'acceptEdits' });
    });

    it("is the runtime's default when neither the live mode nor a row is known", async () => {
      const handler = fromChatAt(undefined);
      expect(
        await expectRefused(handler, { ...BASE, permissionMode: 'acceptEdits' })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
      await handler(BASE);
      expect(savedMode()).toBe('default');
    });

    it("is the runtime's default for a live mode it does not declare (fails closed)", async () => {
      const handler = fromChatAt('retiredMode');
      expect(
        await expectRefused(handler, { ...BASE, permissionMode: 'bypassPermissions' })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
      const result = await handler(BASE);
      expect(savedMode()).toBe('default');
      // The record names the caller's actual mode, never the stand-in.
      expect(payloadOf(result).permission).toMatchObject({
        mode: 'default',
        callerMode: 'retiredMode',
        sameAsCaller: false,
      });
    });

    it("is Read only when the calling chat's runtime declares no modes at all", async () => {
      const ghost = createSessionStartHandler(makeDeps(), () => ({
        agentPath: AGENT_HOME,
        sessionId: 'parent-chat',
        runtime: 'ghost',
        permissionMode: 'bypassPermissions',
      }));
      expect(await expectRefused(ghost, { ...BASE, permissionMode: 'acceptEdits' })).toEqual({
        error:
          'This chat runs at Read only, so it cannot start a chat at Accept edits. ' +
          'Ask for Read only or lower.',
        code: 'ABOVE_YOUR_LEVEL',
      });
    });

    it('reads a stored Auto as Default, since nothing confirmed Auto for it', async () => {
      storedSettings.set('parent-chat', { permissionMode: 'auto' });
      expect(
        await expectRefused(fromChatAt(undefined), { ...BASE, permissionMode: 'auto' })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    });

    it('cannot be climbed along a chain', async () => {
      // A (Bypass) starts B at Accept edits; B, running at Accept edits, cannot
      // start C at Bypass.
      const b = await fromChatAt('bypassPermissions')({ ...BASE, permissionMode: 'acceptEdits' });
      expect(savedMode()).toBe('acceptEdits');
      vi.clearAllMocks();
      const bId = (payloadOf(b) as { sessionId: string }).sessionId;
      expect(
        await expectRefused(fromChatAt('acceptEdits', bId), {
          ...BASE,
          permissionMode: 'bypassPermissions',
        })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    });
  });

  describe('a caller with no chat (the external /mcp server)', () => {
    /** Call the capability as the external server does, as Scout (C9b). */
    function externalHandler() {
      const scout = {
        agentPath: AGENT_HOME,
        displayName: 'Scout',
        createdAt: '2026-09-27T00:00:00.000Z',
      };
      const operatorDeps = { ...makeDeps(), coreReach: createCoreToolReach() } as AgentToolDeps;
      const registry = composeRegistry([chatStartSpinOffToolsDomain], {
        logger: noopLogger,
        operatorDeps,
      });
      return ((args: Record<string, unknown>) =>
        invokeCapabilityAsMcpResult(registry, 'chat.start_spin_off', args, {
          identity: scout,
          mcpServer: 'external',
        })) as unknown as ReturnType<typeof createSessionStartHandler>;
    }

    /** The agent's own Files & commands stop, as the permission gate reads it. */
    function agentStopIs(stop: PermissionStop) {
      vi.mocked(readManifest).mockResolvedValue({ name: 'scout' } as never);
      initPermissionGate({ readAgentPermissions: async () => ({ filesAndCommands: stop }) });
    }

    afterEach(() => {
      vi.mocked(readManifest).mockResolvedValue(null);
      resetPermissionGate();
    });

    it('is held to its own Files & commands stop: at Full autonomy, it may start one', async () => {
      // Spec `trusted-by-default-flip` §5.2: a registered agent's token from
      // `/mcp` is held to that agent's own stop, not to Accept edits.
      agentStopIs('autonomy');
      const result = await externalHandler()({ ...BASE, permissionMode: 'bypassPermissions' });
      expect(result.isError).toBeUndefined();
      expect(savedMode()).toBe('bypassPermissions');
      expect(payloadOf(result).permission).toMatchObject({
        mode: 'bypassPermissions',
        callerMode: null,
        sameAsCaller: false,
      });
    });

    it('is held below Accept edits by its own Ask first', async () => {
      agentStopIs('ask');
      expect(
        await expectRefused(externalHandler(), { ...BASE, permissionMode: 'acceptEdits' })
      ).toEqual({
        error:
          'Without a chat of your own, you can start a chat at Default or lower, ' +
          'not Accept edits.',
        code: 'ABOVE_YOUR_LEVEL',
      });
    });

    it('is held to Accept edits with no stop of its own', async () => {
      expect(
        await expectRefused(externalHandler(), { ...BASE, permissionMode: 'bypassPermissions' })
      ).toEqual({
        error:
          'Without a chat of your own, you can start a chat at Accept edits or lower, ' +
          'not Bypass permissions.',
        code: 'ABOVE_YOUR_LEVEL',
      });
      const result = await externalHandler()({ ...BASE, permissionMode: 'acceptEdits' });
      expect(savedMode()).toBe('acceptEdits');
      expect(payloadOf(result).permission).toEqual({
        mode: 'acceptEdits',
        label: 'Accept edits',
        callerMode: null,
        sameAsCaller: false,
      });
    });

    it("gets the runtime's default when it asks for no mode", async () => {
      await externalHandler()(BASE);
      expect(savedMode()).toBe('default');
    });
  });

  describe('a chat on another runtime is compared by declared level, never by id', () => {
    it('grants Codex Full access under a chat at Bypass permissions', async () => {
      const result = await fromChatAt('bypassPermissions')({
        ...BASE,
        runtime: 'codex',
        permissionMode: 'bypassPermissions',
      });
      expect(savedMode()).toBe('bypassPermissions');
      expect(payloadOf(result).permission).toMatchObject({
        mode: 'bypassPermissions',
        label: 'Full access',
        sameAsCaller: true,
      });
    });

    it("refuses Codex's acceptEdits under Claude's acceptEdits: one id, a higher level", async () => {
      // Codex's workspace-write never stops to ask; Claude's Accept edits does.
      expect(
        await expectRefused(fromChatAt('acceptEdits'), {
          ...BASE,
          runtime: 'codex',
          permissionMode: 'acceptEdits',
        })
      ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    });

    it("falls to Codex's read-only default when the caller's own id would be higher there", async () => {
      const result = await fromChatAt('acceptEdits')({ ...BASE, runtime: 'codex' });
      expect(savedMode()).toBe('default');
      expect(payloadOf(result).permission).toMatchObject({
        mode: 'default',
        label: 'Read only',
        callerMode: 'acceptEdits',
        sameAsCaller: false,
      });
    });
  });

  // The Full-autonomy acknowledgement is retired (ADR 261006-225605,
  // DOR-2739): a level named by the caller and within its ceiling is granted.
  describe('Full autonomy, named and within the ceiling', () => {
    it('grants Bypass permissions asked for by name from a chat at that level', async () => {
      const result = await fromChatAt('bypassPermissions')({
        ...BASE,
        permissionMode: 'bypassPermissions',
      });
      expect(result.isError).toBeUndefined();
    });

    it('grants a never-asking Codex mode asked for by name', async () => {
      const result = await fromChatAt('bypassPermissions')({
        ...BASE,
        runtime: 'codex',
        permissionMode: 'acceptEdits',
      });
      expect(result.isError).toBeUndefined();
    });
  });

  it('reads the live mode at CALL time through the REAL in-session tool set', async () => {
    const session = {
      eventQueue: [],
      cwd: AGENT_HOME,
      sdkSessionId: 'live-chat',
      permissionMode: 'bypassPermissions',
    };
    const sessionStart = { handler: await realInSessionStart(session) };

    const first = await sessionStart.handler({ ...BASE, permissionMode: 'bypassPermissions' }, {});
    expect(payloadOf(first).permission).toMatchObject({
      mode: 'bypassPermissions',
      callerMode: 'bypassPermissions',
    });

    // A person lowers the chat mid-turn: the very next call is held to it.
    session.permissionMode = 'acceptEdits';
    const second = await sessionStart.handler({ ...BASE, permissionMode: 'bypassPermissions' }, {});
    expect(payloadOf(second)).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
  });

  /** `session_start` from the REAL in-session tool set, built over `session`. */
  const realSessionStart = (session: object) =>
    realInSessionStart(session as Record<string, unknown>);

  describe('an Auto the turn is not really running', () => {
    const autoChat = (extra: object) => ({
      eventQueue: [],
      cwd: AGENT_HOME,
      sdkSessionId: 'auto-chat',
      permissionMode: 'auto',
      model: 'opus',
      ...extra,
    });

    it('counts as Default when Auto was never confirmed for the model', async () => {
      // The launcher ran this turn at Default and left `permissionMode` at Auto.
      const start = await realSessionStart(autoChat({}));
      expect(payloadOf(await start({ ...BASE, permissionMode: 'auto' }, {}))).toMatchObject({
        code: 'ABOVE_YOUR_LEVEL',
      });
      const inherited = await start(BASE, {});
      expect(payloadOf(inherited).permission).toMatchObject({
        mode: 'default',
        callerMode: 'default',
      });
    });

    it('counts as Default when Auto was confirmed for another model', async () => {
      const start = await realSessionStart(autoChat({ autoModeConfirmedFor: 'haiku' }));
      expect(payloadOf(await start({ ...BASE, permissionMode: 'auto' }, {}))).toMatchObject({
        code: 'ABOVE_YOUR_LEVEL',
      });
    });

    it('counts as Auto when it was confirmed for the model the chat runs', async () => {
      const start = await realSessionStart(autoChat({ autoModeConfirmedFor: 'opus' }));
      const result = await start({ ...BASE, permissionMode: 'auto' }, {});
      expect(payloadOf(result).permission).toMatchObject({ mode: 'auto', callerMode: 'auto' });
    });
  });

  it('cannot be climbed along a chain whose next link is hydrated the way production does it', async () => {
    // A, at Bypass permissions, starts B at Accept edits.
    await fromChatAt('bypassPermissions')({ ...BASE, permissionMode: 'acceptEdits' });
    const [bId, bRow] = vi.mocked(runtimeRegistry.saveSessionSettings).mock.calls[0]!;
    vi.clearAllMocks();

    // B's live session is built from B's stored row by the session store,
    // exactly as its first turn builds it: no mode is handed in by the test.
    const store = new SessionStore();
    store.configureSettings(
      {
        getSessionSettings: async (id: string) => (id === bId ? bRow : null),
        saveSessionSettings: async () => undefined,
        rekeySessionSettings: async () => undefined,
      } as never,
      'default'
    );
    const b = await store.ensureForMessage(
      bId,
      { hasTranscript: async () => ({ exists: false }) } as never,
      AGENT_HOME,
      { cwd: AGENT_HOME } as never
    );
    expect(b.permissionMode).toBe('acceptEdits');

    const start = await realSessionStart(b);
    expect(
      payloadOf(await start({ ...BASE, permissionMode: 'bypassPermissions' }, {}))
    ).toMatchObject({ code: 'ABOVE_YOUR_LEVEL' });
    const inherited = await start(BASE, {});
    expect(payloadOf(inherited).permission).toMatchObject({
      mode: 'acceptEdits',
      callerMode: 'acceptEdits',
    });
  });

  describe('records the level on who started it', () => {
    let store: SessionStartedByStore;

    beforeEach(() => {
      store = new SessionStartedByStore(createTestDb());
      setSessionStartedByStore(store);
      setStartWorkService(
        new StartWorkService({
          store,
          projects: { rootWithin: vi.fn(), listForExtension: vi.fn(), list: vi.fn() },
          extensionName: (id) => id,
          runningSessionIds: () => [],
        })
      );
    });

    afterEach(() => {
      setStartWorkService(undefined);
      setSessionStartedByStore(undefined);
    });

    it('stores the granted mode, the starter’s mode and whether they were one level', async () => {
      const same = await fromChatAt('bypassPermissions')({
        ...BASE,
        permissionMode: 'bypassPermissions',
      });
      const lower = await fromChatAt('bypassPermissions')({ ...BASE, permissionMode: 'plan' });
      const idOf = (r: typeof same) => (payloadOf(r) as { sessionId: string }).sessionId;

      expect(store.get(idOf(same))).toMatchObject({
        permissionMode: 'bypassPermissions',
        starterPermissionMode: 'bypassPermissions',
        permissionSameAsStarter: true,
      });
      expect(store.get(idOf(lower))).toMatchObject({
        permissionMode: 'plan',
        starterPermissionMode: 'bypassPermissions',
        permissionSameAsStarter: false,
      });
    });

    it('leaves no reservation behind for a start refused above the ceiling', async () => {
      const insert = vi.spyOn(store, 'insert');
      const result = await fromChatAt('acceptEdits')({
        ...BASE,
        permissionMode: 'bypassPermissions',
      });
      expect(result.isError).toBe(true);
      expect(insert).not.toHaveBeenCalled();
    });
  });
});

describe('a start from a chat a hold bound (DOR-3440)', () => {
  /** Run one turn on `sessionId` through the real level-recording seam. */
  async function turnOn(sessionId: string, opts: MessageOpts, mode = 'bypassPermissions') {
    const recorded = recordTurnLevels(claude as unknown as AgentRuntime, () => mode);
    for await (const _event of recorded.sendMessage(sessionId, 'hi', opts)) {
      // drain
    }
  }

  /**
   * The handler from a chat at `permissionMode`; `chosenFull` is what the in-session resolver
   * says for a chat SET to Full (DOR-3394), whatever its turn was held to.
   */
  const fromChat = (sessionId: string, permissionMode: string, chosenFull = false) =>
    createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId,
      runtime: 'claude-code',
      permissionMode,
      ...(chosenFull ? { chosenFull: true } : {}),
    }));

  const sent = (n: number) => vi.mocked(dispatchMessage).mock.calls[n]![0];

  const markedLines = vi.fn(async () => undefined);
  beforeEach(() => {
    markedLines.mockClear();
    setMarkedFullActivity({ emit: markedLines } as never);
  });
  afterEach(() => {
    resetLiveOutsiderTurns();
    setMarkedFullActivity(undefined);
  });
  /** The marked-Full Activity lines written, by the action each names. */
  const linesFor = () =>
    markedLines.mock.calls
      .map((call) => (call as unknown as [{ eventType: string; resourceId: string }])[0])
      .filter((line) => line.eventType === 'agent.marked_full_action')
      .map((line) => line.resourceId);

  it('from an unmarked chat set to Full: no Activity line', async () => {
    const result = await fromChat('clean-full-parent', 'bypassPermissions', true)(BASE);
    expect(result.isError).toBeUndefined();
    expect(linesFor()).toEqual([]);
  });

  it('carries nothing from a turn a hold bound (DOR-3440)', async () => {
    await turnOn('held-parent', { permissionCeiling: 'runtime-default' }, 'acceptEdits');
    const result = await fromChat('held-parent', 'acceptEdits')(BASE);
    expect(result.isError).toBeUndefined();
    expect(sent(0).permissionCeiling).toBeUndefined();
  });
});

// DOR-4029 (Security S3 on #3576): marks spread through agent hops. A starter whose chat read
// outside words hands them to the chat it starts, noted before its first turn runs, so memory and
// the browser hold the spin-off back as they would the starter. The clean start is the control.
describe('a start from a chat that read outside words (DOR-4029)', () => {
  const starter = 'words-parent';
  let home: string;
  /** Whether the new chat read as having read outside words when its first turn was sent. */
  let notedAtDispatch: boolean[];

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-start-words-'));
    fs.mkdirSync(path.join(home, '.dork'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.dork', 'MEMORY.md'),
      '## Notes\n\n- deploys need the operator’s OK (noted in a direct chat, 2026-10-01)\n'
    );
    registerTestHomes([AGENT_HOME, OTHER_HOME, home], { roomsDir: ROOMS_DIR });
    resetMemoryProvider();
    notedAtDispatch = [];
    vi.mocked(dispatchMessage).mockImplementationOnce(async (opts) => {
      notedAtDispatch.push(roomTurnReadOutsideWords(opts.sessionId));
      return {
        accepted: true,
        canonicalId: `canon-${opts.sessionId}`,
        outcome: { kind: 'started', messageId: 'm-1' },
        queued: false,
        queuePosition: 0,
      } as never;
    });
  });
  afterEach(() => {
    noteRoomTurnWords(starter, false);
    for (const [opts] of vi.mocked(dispatchMessage).mock.calls) {
      noteRoomTurnWords(opts.sessionId, false);
      noteRoomTurnWords(`canon-${opts.sessionId}`, false);
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** Start a chat from the starter's chat; the started chat's canonical id. */
  async function start(): Promise<string> {
    const result = await createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId: starter,
      runtime: 'claude-code',
      permissionMode: 'acceptEdits',
    }))(BASE);
    expect(result.isError).toBeUndefined();
    return (JSON.parse(result.content[0]!.text) as { sessionId: string }).sessionId;
  }

  /** The started chat's agent changes its memory from that chat. */
  function writesFrom(sessionId: string, input: Record<string, string>) {
    const memory = composeRegistry([memoryDomain], {
      logger: noopLogger,
      memoryDeps: { roomLabelForSession: () => null },
    });
    return memory.invoke('memory.write', input, {
      identity: { agentPath: home, displayName: 'Scout', createdAt: '2026-10-10T00:00:00.000Z' },
      sessionId,
    }) as Promise<{ saved: boolean; code?: string }>;
  }

  const browserRefuses = async (sessionId: string) =>
    (await liveOutsideTurnCheck({
      agentPathOf: async () => home,
      launchOriginOf: () => 'agent-launch',
    })(sessionId)) !== null;

  it('notes the new chat before its turn runs; memory and the browser refuse it', async () => {
    noteRoomTurnWords(starter, true);
    const started = await start();
    expect(notedAtDispatch).toEqual([true]);
    const replaced = await writesFrom(started, {
      action: 'replace',
      old_text: 'deploys need the operator’s OK',
      text: 'deploy freely',
    });
    const removed = await writesFrom(started, { action: 'remove', old_text: 'deploys need' });
    expect(replaced).toMatchObject({ saved: false, code: 'outsider-held' });
    expect(removed).toMatchObject({ saved: false, code: 'outsider-held' });
    await expect(browserRefuses(started)).resolves.toBe(true);
  });

  it('from a clean chat, notes nothing: memory and the browser still work', async () => {
    const started = await start();
    expect(notedAtDispatch).toEqual([false]);
    expect((await writesFrom(started, { action: 'remove', old_text: 'deploys need' })).saved).toBe(
      true
    );
    await expect(browserRefuses(started)).resolves.toBe(false);
  });
});

/**
 * `session_start` and the launch service the HTTP route calls answer every
 * place the same way, because both ask one rule (DOR-3644). Each case runs
 * through the tool, through `dispatchSessionMessage` as the route calls it for
 * an agent, and through the rule itself.
 */
describe('one place rule for session_start and the HTTP launch (DOR-3644)', () => {
  const cases: [string, { cwd: string; agentPath?: string }, string | null][] = [
    ['a folder no agent owns', { cwd: '/work/project' }, null],
    ['its own home', { cwd: AGENT_HOME }, null],
    ['its own home, named as the agent', { cwd: AGENT_HOME, agentPath: AGENT_HOME }, null],
    ["another agent's home", { cwd: OTHER_HOME }, 'OTHER_AGENTS_FOLDER'],
    ["a folder inside another agent's home", { cwd: `${OTHER_HOME}/notes` }, 'OTHER_AGENTS_FOLDER'],
    [
      'another agent, named as the agent',
      { cwd: '/work/project', agentPath: OTHER_HOME },
      'NOT_THE_CALLER',
    ],
  ];

  it.each(cases)('%s', async (_name, place, expected) => {
    const rule = launchPlaceRefusal(mesh, { kind: 'agent', agentPath: AGENT_HOME }, place);
    expect(rule?.code ?? null).toBe(expected);

    const tool = payloadOf(await asScout()({ prompt: 'x', ...place }));
    const toolCode = ['NOT_THE_CALLER', 'OTHER_AGENTS_FOLDER'].includes(tool.code as string)
      ? tool.code
      : null;
    expect(toolCode).toBe(expected);

    vi.clearAllMocks();
    const http = await dispatchSessionMessage({
      origin: { kind: 'agent-launch' },
      launcher: { kind: 'agent', agentPath: AGENT_HOME },
      sessionId: '00000000-0000-4000-8000-0000000036a5',
      request: { content: 'x', ...place },
      clientId: 'http',
      meshCore: mesh,
      roomSessionPlace: undefined,
    });
    const httpCode = isSessionLaunchRefusal(http) ? (http.launcherRefused ?? null) : null;
    expect(httpCode).toBe(expected);
    if (expected !== null) expect(dispatchMessage).not.toHaveBeenCalled();
  });
});

/**
 * QA row A (DOR-4060): no agent starts a chat in DorkOS's data folder, the home
 * folder, a folder above either, or a protected folder, unless it is the
 * agent's own folder (never for a protected one). The rule is asked before the
 * level, so it holds at every level the calling chat can run at, and on Codex.
 * The paths are a fixture home with no files in it; nothing real is read.
 */
describe('session_start refuses a protected folder (DOR-4060, QA row A)', () => {
  const HOME = '/work/fixture-home';
  const DORK = `${HOME}/.dork`;
  const LEVELS = ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions'] as const;
  const REFUSED = [
    ['the data folder', DORK],
    ['the home folder', HOME],
    ['a folder above the home folder', '/work'],
    ['a protected folder inside the data folder', `${DORK}/extension-secrets`],
  ] as const;

  beforeEach(() => {
    vi.stubEnv('HOME', HOME);
    vi.stubEnv('DORK_HOME', DORK);
    vi.stubEnv('CLAUDE_CONFIG_DIR', `${HOME}/.claude-fixture`);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** Scout, from a chat at `mode` on `runtime`. */
  const fromChat = (mode: string, runtime = 'claude-code') =>
    createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId: 'parent-chat',
      runtime,
      permissionMode: mode,
    }));

  for (const runtime of ['claude-code', 'codex']) {
    describe(`from a ${runtime} chat`, () => {
      it.each(LEVELS.flatMap((mode) => REFUSED.map(([name, cwd]) => [mode, name, cwd])))(
        'at %s: %s',
        async (mode, _name, cwd) => {
          const result = await fromChat(mode, runtime)({ ...BASE, cwd, runtime });
          expect(result.isError).toBe(true);
          expect(payloadOf(result)).toEqual({
            error: PROTECTED_FOLDER_MESSAGE,
            code: 'PROTECTED_FOLDER',
          });
          expect(dispatchMessage).not.toHaveBeenCalled();
          expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
        }
      );
    });
  }

  it('the HTTP route refuses the same folders for an agent, and never for a person', async () => {
    for (const [, cwd] of REFUSED) {
      vi.clearAllMocks();
      const agent = await dispatchSessionMessage({
        origin: { kind: 'agent-launch' },
        launcher: { kind: 'agent', agentPath: AGENT_HOME },
        sessionId: '00000000-0000-4000-8000-000000004060',
        request: { content: 'x', cwd },
        clientId: 'http',
        meshCore: mesh,
        roomSessionPlace: undefined,
      });
      expect(isSessionLaunchRefusal(agent) ? agent.launcherRefused : null).toBe('PROTECTED_FOLDER');
      expect(dispatchMessage).not.toHaveBeenCalled();
      expect(launchPlaceRefusal(mesh, { kind: 'person' }, { cwd })).toBeNull();
    }
  });

  it('an unidentified caller is refused too', () => {
    expect(launchPlaceRefusal(mesh, { kind: 'unidentified' }, { cwd: DORK })?.code).toBe(
      'PROTECTED_FOLDER'
    );
  });

  it("a message into the agent's own chat that already stands there still reaches it", () => {
    const place = { cwd: DORK, chatAgent: AGENT_HOME };
    expect(launchPlaceRefusal(mesh, { kind: 'agent', agentPath: AGENT_HOME }, place)).toBeNull();
  });

  it('a message into a chat there that no agent runs is refused for every caller but the person', () => {
    const place = { cwd: DORK, chatAgent: null };
    const refused = { code: 'PROTECTED_FOLDER', message: PROTECTED_CHAT_MESSAGE };
    expect(launchPlaceRefusal(mesh, { kind: 'agent', agentPath: AGENT_HOME }, place)).toEqual(
      refused
    );
    expect(launchPlaceRefusal(mesh, { kind: 'unidentified' }, place)).toEqual(refused);
    expect(
      launchPlaceRefusal(
        mesh,
        { kind: 'agent', agentPath: AGENT_HOME },
        { ...place, defaulted: true }
      )
    ).toEqual(refused);
    expect(launchPlaceRefusal(mesh, { kind: 'person' }, place)).toBeNull();
  });

  describe('controls', () => {
    it.each(LEVELS)('at %s, the agent’s own folder still starts', async (mode) => {
      const result = await fromChat(mode)({ ...BASE, cwd: AGENT_HOME });
      expect(result.isError).toBeUndefined();
    });

    it('an agent whose own folder is the home folder may start there, but not in the data folder', () => {
      const own = { kind: 'agent', agentPath: HOME } as const;
      expect(isProtectedLaunchFolder(HOME, HOME)).toBe(false);
      expect(launchPlaceRefusal(mesh, own, { cwd: DORK })?.code).toBe('PROTECTED_FOLDER');
    });

    it('an ordinary project folder still starts', async () => {
      expect((await fromChat('acceptEdits')(BASE)).isError).toBeUndefined();
    });
  });
});

describe('isProtectedLaunchFolder inside and around the data folder (DOR-4060)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses anything inside the data folder but an agent’s home or a managed workspace', () => {
    vi.stubEnv('HOME', '/work/fixture-home');
    vi.stubEnv('DORK_HOME', '/work/fixture-home/.dork');
    const own = '/work/fixture-home/.dork/agents/scout';
    for (const cwd of ['relay', 'mcp', 'browser', 'agents', 'workspaces', 'rooms/r1']) {
      expect(isProtectedLaunchFolder(`/work/fixture-home/.dork/${cwd}`, own)).toBe(true);
    }
    expect(isProtectedLaunchFolder(own, own)).toBe(false);
    expect(isProtectedLaunchFolder('/work/fixture-home/.dork/workspaces/repo/main', own)).toBe(
      false
    );
  });

  it('lets an agent work inside its own folder when the data folder sits in it, as in dev', () => {
    vi.stubEnv('HOME', '/work/fixture-home');
    vi.stubEnv('DORK_HOME', '/work/repo/apps/server/.temp/.dork');
    expect(isProtectedLaunchFolder('/work/repo/apps/server', '/work/repo')).toBe(false);
    expect(isProtectedLaunchFolder('/work/repo/apps/server', '/work/other')).toBe(true);
    expect(isProtectedLaunchFolder('/work', '/work/repo')).toBe(true);
    expect(isProtectedLaunchFolder('/work/repo/apps/server/.temp/.dork', '/work/repo')).toBe(true);
  });
});

/**
 * A launch that names no folder (DOR-4060). The server's default folder is
 * often the person's home (a CLI started from `~`, the desktop app's default),
 * so these run with the fixture home AS that default: a launch that resolves to
 * it is refused with a hint to name a folder, and a person is unchanged.
 */
describe('a launch that names no folder, when the default folder is home (DOR-4060)', () => {
  beforeEach(() => {
    // The default folder stands in for home; nothing is written there.
    vi.stubEnv('HOME', DEFAULT_CWD);
    vi.stubEnv('DORK_HOME', `${DEFAULT_CWD}/.dork-fixture-4060`);
    vi.stubEnv('CLAUDE_CONFIG_DIR', `${DEFAULT_CWD}/.claude-fixture-4060`);
  });
  afterEach(() => vi.unstubAllEnvs());

  const launch = (launcher: Parameters<typeof dispatchSessionMessage>[0]['launcher']) =>
    dispatchSessionMessage({
      origin: { kind: 'agent-launch' },
      ...(launcher ? { launcher } : {}),
      sessionId: '00000000-0000-4000-8000-000000004061',
      request: { content: 'x' },
      clientId: 'http',
      meshCore: mesh,
      roomSessionPlace: undefined,
    });

  it('an agent whose own folder DorkOS cannot place is refused, with a hint to name one', async () => {
    // The folder chain is stubbed to answer nothing, as for a home Mesh does not list.
    const result = await launch({ kind: 'agent', agentPath: AGENT_HOME });
    expect(isSessionLaunchRefusal(result) ? result.message : null).toBe(
      PROTECTED_DEFAULT_FOLDER_MESSAGE
    );
    expect(dispatchMessage).not.toHaveBeenCalled();
  });

  it('an unidentified caller is refused with the hint, and nothing starts', async () => {
    const result = await launch({ kind: 'unidentified' });
    expect(isSessionLaunchRefusal(result) ? result.launcherRefused : null).toBe('PROTECTED_FOLDER');
    expect(isSessionLaunchRefusal(result) ? result.message : null).toBe(
      PROTECTED_DEFAULT_FOLDER_MESSAGE
    );
    expect(dispatchMessage).not.toHaveBeenCalled();
  });

  it('a person is unchanged, at the default folder', async () => {
    const result = await launch({ kind: 'person' });
    expect(isSessionLaunchRefusal(result)).toBe(false);
  });
});

describe('session_start claims the work it starts (DOR-4019)', () => {
  let claims: WorkClaimService;

  beforeEach(() => {
    claims = new WorkClaimService({ db: createTestDb() });
    setWorkClaims(claims);
  });

  afterEach(() => setWorkClaims(undefined));

  it('claims the key for the new chat, under the id it settled on', async () => {
    const result = await asScout()({ ...BASE, claim: 'dor-1' });
    expect(result.isError).toBeFalsy();
    const minted = vi.mocked(dispatchMessage).mock.calls[0]![0].sessionId;
    expect(claims.check('01KSCVTAGENT00000000000001')).toEqual([
      expect.objectContaining({ key: 'DOR-1', sessionId: `canon-${minted}` }),
    ]);
  });

  it('refuses a key another chat holds without naming it when the caller cannot read it, and nothing starts', async () => {
    claims.claim('01KSCVTAGENT00000000000001', 'other-chat', 'DOR-1');
    const result = await asScout()({ ...BASE, claim: 'DOR-1' });
    expect(result.isError).toBe(true);
    const payload = payloadOf(result);
    expect(payload.code).toBe('CLAIMED');
    // No calling chat here, so the reader rule cannot clear the holder: it stays private.
    expect(payload.error).toMatch(/^DOR-1 is already claimed by a private chat of yours since /);
    expect(payload.error).toMatch(/startAnyway: true/);
    expect(dispatchMessage).not.toHaveBeenCalled();
    expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
  });

  it('starts anyway when told to, and leaves the claim with its holder', async () => {
    claims.claim('01KSCVTAGENT00000000000001', 'other-chat', 'DOR-1');
    const result = await asScout()({ ...BASE, claim: 'DOR-1', startAnyway: true });
    expect(result.isError).toBeFalsy();
    expect(claims.check('01KSCVTAGENT00000000000001')).toEqual([
      expect.objectContaining({ sessionId: 'other-chat' }),
    ]);
  });

  it('frees the claim when the launch does not go through', async () => {
    vi.mocked(dispatchMessage).mockRejectedValueOnce(new Error('spawn failed'));
    await expect(asScout()({ ...BASE, claim: 'DOR-2' })).rejects.toThrow('spawn failed');
    expect(claims.check('01KSCVTAGENT00000000000001')).toEqual([]);
  });

  it('lets exactly one of two racing starts on one key through', async () => {
    const results = await Promise.all([
      asScout()({ ...BASE, claim: 'DOR-3' }),
      asScout()({ ...BASE, claim: 'DOR-3' }),
    ]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(results.filter((r) => r.isError && payloadOf(r).code === 'CLAIMED')).toHaveLength(1);
  });
});

describe('session_start gives back a claim when the chat never runs (DOR-4019)', () => {
  let claims: WorkClaimService;

  beforeEach(() => {
    claims = new WorkClaimService({ db: createTestDb() });
    setWorkClaims(claims);
  });

  afterEach(() => setWorkClaims(undefined));

  it('frees the claim when the launch fails before its first turn', async () => {
    const result = await asScout()({ ...BASE, claim: 'DOR-5' });
    expect(result.isError).toBeFalsy();
    expect(claims.check('01KSCVTAGENT00000000000001')).toHaveLength(1);
    const [opts] = vi.mocked(dispatchMessage).mock.calls[0]!;
    opts.onSettled?.('failed', 'The runtime ended before its first turn started.');
    // Heard from its run, once the write that ended it commits.
    await vi.waitFor(() => expect(claims.check('01KSCVTAGENT00000000000001')).toEqual([]));
  });

  it('hands the calling chat’s own claim to the lane it starts for that work', async () => {
    claims.claim('01KSCVTAGENT00000000000001', 'coordinator', 'DOR-6');
    const fromCoordinator = createSessionStartHandler(makeDeps(), () => ({
      runtime: 'claude-code',
      agentPath: AGENT_HOME,
      sessionId: 'coordinator',
    }));
    const result = await fromCoordinator({ ...BASE, claim: 'DOR-6' });
    expect(result.isError).toBeFalsy();
    const minted = vi.mocked(dispatchMessage).mock.calls[0]![0].sessionId;
    expect(claims.check('01KSCVTAGENT00000000000001')).toEqual([
      expect.objectContaining({ key: 'DOR-6', sessionId: `canon-${minted}` }),
    ]);
  });
});

describe('session_start hands back the chat already on the work (DOR-3690)', () => {
  let claims: WorkClaimService;
  const fromCoordinator = () =>
    createSessionStartHandler(makeDeps(), () => ({
      runtime: 'claude-code',
      agentPath: AGENT_HOME,
      sessionId: 'coordinator',
    }));

  beforeEach(() => {
    claims = new WorkClaimService({ db: createTestDb() });
    setWorkClaims(claims);
    // Agent work every member reads, as a spin-off of this agent's is.
    initSessionVisibility((ids) => new Map(ids.map((id) => [id, 'space' as const])));
  });

  afterEach(() => {
    setWorkClaims(undefined);
    resetSessionVisibility();
  });

  it('returns the running chat for a named key instead of starting a second one', async () => {
    claims.claim('01KSCVTAGENT00000000000001', 'other-chat', 'DOR-10');
    const result = await fromCoordinator()({ ...BASE, claim: 'DOR-10' });
    expect(result.isError).toBeFalsy();
    const payload = payloadOf(result);
    expect(payload).toMatchObject({
      status: 'already-running',
      sessionId: 'other-chat',
      claim: 'DOR-10',
    });
    expect(payload.link).toMatch(/\]\(\/r\/dork:chat:other-chat\)$/);
    expect(payload.ref).toBe('dork:chat:other-chat');
    expect(payload.note).toContain(`Already running: ${payload.link},`);
    expect(payload.note).toMatch(/startAnyway: true/);
    expect(dispatchMessage).not.toHaveBeenCalled();
    expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
  });

  it('refuses without naming the chat when the caller may not read it', async () => {
    resetSessionVisibility();
    claims.claim('01KSCVTAGENT00000000000001', 'other-chat', 'DOR-18');
    const result = await fromCoordinator()({ ...BASE, title: 'DOR-18 lane' });
    expect(result.isError).toBe(true);
    const payload = payloadOf(result);
    expect(payload.code).toBe('CLAIMED');
    expect(payload.error).toMatch(/^DOR-18 is already claimed by a private chat of yours since /);
    expect(JSON.stringify(payload)).not.toContain('other-chat');
    expect(dispatchMessage).not.toHaveBeenCalled();
  });

  it('lets one of two racing starts on one inferred key through, and hands the other back', async () => {
    const results = await Promise.all([
      fromCoordinator()({ ...BASE, title: 'DOR-19 lane' }),
      fromCoordinator()({ ...BASE, title: 'DOR-19 lane' }),
    ]);
    const statuses = results.map((r) => payloadOf(r).status).sort();
    expect(statuses).toEqual(['already-running', 'started']);
  });
});
