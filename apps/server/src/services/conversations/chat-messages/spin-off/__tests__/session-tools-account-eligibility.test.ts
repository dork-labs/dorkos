/**
 * `session_start` holds to the account rules (spec `flow-multiproject` §8.4):
 * a named account that may not work in the folder's project is refused with
 * `ACCOUNT_REFUSED` and the plain sentence before the advisor is asked, and an
 * unnamed launch whose agent/default account may not work there, with no other
 * account allowed, is refused the same way by the launch service's own check.
 * Either way nothing starts and no settings row is left behind.
 *
 * The launch service is real down to the dispatcher, as in
 * `session-tools.test.ts`; the fake Claude runtime's `checkLaunchAccount` runs
 * the real pre-launch ladder check, so the unnamed refusal is production's.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MeshCore } from '@dorkos/mesh';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';

const runtimes = vi.hoisted(() => new Map<string, unknown>());
const rules = vi.hoisted(() => ({ claudeCode: {} as Record<string, unknown> }));

vi.mock('../../../../core/runtime-registry.js', () => ({
  runtimeRegistry: {
    computerRuntimeForAgentPath: () => undefined,
    getNativeSessionCwd: vi.fn(() => null),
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
    resolveSessionRuntime: vi.fn(async () => ({ type: 'claude-code', bound: false })),
    saveSessionSettings: vi.fn(async () => undefined),
    discardSessionSettings: vi.fn(async () => undefined),
  },
}));
vi.mock('../../../../../lib/boundary.js', () => ({
  // The protected-folder rule finds the home folder through this (DOR-4060).
  expandTilde: (p: string) => (p === '~' ? (process.env.HOME ?? '/') : p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
}));
vi.mock('../../../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) => (key === 'runtimes' ? { claudeCode: rules.claudeCode } : undefined),
    set: vi.fn(),
  },
}));
vi.mock('../../../../core/usage/account-eligibility.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../core/usage/account-eligibility.js')>()),
  projectOfFolder: vi.fn(async (cwd: string | null | undefined) =>
    cwd === '/work/project' ? { root: '/work/project', name: 'project' } : null
  ),
}));
vi.mock('../../../../telemetry/reporters/usage-reporter.js', () => ({ reportUsageEvent: vi.fn() }));
vi.mock('../../../../workspace/room-session-place.js', () => ({
  resolveSessionCwdWithRoom: vi.fn(async (opts: { cwd?: string }) => ({
    rung: 'explicit',
    cwd: opts.cwd,
  })),
}));
vi.mock('@dorkos/shared/manifest', () => ({ readManifest: vi.fn(async () => null) }));
vi.mock('../../../../session/session-state-projector.js', () => ({
  getOrCreateProjector: vi.fn(() => ({ cwd: undefined })),
  onProjectorRekey: vi.fn(() => () => undefined),
}));
vi.mock('../../../../session/projector-persistence.js', () => ({
  persistenceModeFor: vi.fn(() => 'none'),
}));
vi.mock('../../../../telemetry/dispatch-buffers.js', () => ({
  recordDispatchStart: vi.fn(),
  recordDispatchEnd: vi.fn(),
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
import { dispatchMessage } from '../../../../session/message-dispatcher.js';
import { setAccountUsageStore } from '../../../../core/usage/current-usage-store.js';
import type { AccountUsageStore } from '../../../../core/usage/account-usage-store.js';
import type { RuntimeAccount } from '../../../../core/usage/runtime-accounts.js';
import {
  __resetAccountAdvisorForTests,
  registerAccountAdvisor,
} from '../../../../core/usage/account-advisor.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { checkClaudeLaunchAccount } from '../../../../runtimes/claude-code/launch-account-check.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import { createSessionStartHandler } from '../../../../../startup/agent-tool-reach/session-start.js';
import { installSpinOffPort } from './session-tools-port.fixture.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { roomTurnReadOutsideWords } from '../../../../core/turn-power/outside-words.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../../../core/turn-power/mark-record/ever-outside.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

const AGENT_HOME = '/work/agents/scout';

const SCOUT = {
  id: '01KSCVTAGENT00000000000001',
  name: 'scout',
  displayName: 'Scout',
  projectPath: AGENT_HOME,
};
const mesh = { listWithPaths: () => [SCOUT] } as unknown as MeshCore;
let uninstallPort: () => void;

function makeDeps(): AgentToolDeps {
  return {
    meshCore: mesh,
    activityService: { emit: vi.fn(async () => undefined) },
  } as unknown as AgentToolDeps;
}

function asScout() {
  return createSessionStartHandler(makeDeps(), () => ({ agentPath: AGENT_HOME }));
}

function account(id: string, label: string): RuntimeAccount {
  return {
    runtime: 'claude-code',
    id,
    path: `/accounts/${id}`,
    canonicalPath: `/accounts/${id}`,
    label,
    color: '#123456',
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

function payloadOf(result: { content: { text: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

const BASE = { prompt: 'Fix the flaky test', cwd: '/work/project' };
const advisorRank = vi.fn();
const ORIGINAL_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;

let claude: FakeAgentRuntime & { checkLaunchAccount?: unknown };

beforeEach(() => {
  uninstallPort = installSpinOffPort(() => [SCOUT]);
  vi.clearAllMocks();
  delete process.env.CLAUDE_CONFIG_DIR;
  __resetAccountAdvisorForTests();
  registerTestHomes([AGENT_HOME], { roomsDir: '/work/rooms' });
  advisorRank.mockImplementation(async (candidates: { id: string }[]) => ({
    accounts: candidates.map((c) => ({ id: c.id, eligible: true, reason: 'ok' })),
    recommendedId: null,
  }));
  registerAccountAdvisor('flow', { rank: advisorRank });
  // Work may work anywhere; Client Work only in client-app.
  rules.claudeCode = {
    defaultAccount: null,
    accounts: [
      { id: 'work', path: '/accounts/work', label: 'Work', color: null, onlyProjects: null },
      {
        id: 'client',
        path: '/accounts/client',
        label: 'Client Work',
        color: null,
        onlyProjects: ['/clients/client-app'],
      },
    ],
    defaultAccountOnlyProjects: null,
    projectAccounts: {},
  };
  runtimes.clear();
  claude = new FakeAgentRuntime('claude-code');
  claude.getCapabilities.mockReturnValue({
    ...claude.getCapabilities(),
    supportsAccounts: true,
    // The real declared modes, so the default a start inherits is the real one.
    permissionModes: CLAUDE_CODE_CAPABILITIES.permissionModes,
  });
  claude.checkLaunchAccount = vi.fn((_sid: string, cwd: string, hintId?: string) =>
    checkClaudeLaunchAccount({ cwd, hintId })
  );
  runtimes.set('claude-code', claude);
  const accounts = [account('work', 'Work'), account('client', 'Client Work')];
  setAccountUsageStore({
    listAccounts: (runtime?: string) =>
      accounts.filter((a) => runtime === undefined || a.runtime === runtime),
    usageOfAccount: (a: RuntimeAccount) => usage(a),
    peek: () => [],
    onChange: () => () => undefined,
  } as unknown as AccountUsageStore);
});

afterEach(() => {
  for (const [opts] of vi.mocked(dispatchMessage).mock.calls) opts.onSettled?.('ok');
  uninstallPort();
  setAccountUsageStore(undefined);
  clearTestHomes();
  __resetAccountAdvisorForTests();
  if (ORIGINAL_CLAUDE_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = ORIGINAL_CLAUDE_CONFIG_DIR;
});

function expectNothingStarted(): void {
  expect(dispatchMessage).not.toHaveBeenCalled();
  expect(runtimeRegistry.persistSessionRuntime).not.toHaveBeenCalled();
}

describe('session_start — the account rules', () => {
  it('refuses a named account that may not work in the project, before the advisor', async () => {
    const result = await asScout()({ ...BASE, account: 'client' });

    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toEqual({
      error:
        "Client Work can't be used in project. It's set to work only in client-app. Pick another account, or change this in Settings → Runtimes.",
      code: 'ACCOUNT_REFUSED',
    });
    expect(advisorRank).not.toHaveBeenCalled();
    expectNothingStarted();
    expect(runtimeRegistry.saveSessionSettings).not.toHaveBeenCalled();
  });

  it('starts on a named account the rules allow (control)', async () => {
    const result = await asScout()({ ...BASE, account: 'work' });
    expect(result.isError).toBeUndefined();
    expect(dispatchMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dispatchMessage).mock.calls[0]![0].accountHint).toBe('work');
  });

  it('refuses an unnamed launch when no account may work here, and leaves no row', async () => {
    rules.claudeCode.defaultAccountOnlyProjects = ['/clients/client-app'];
    (rules.claudeCode.accounts as Record<string, unknown>[])[0].onlyProjects = [
      '/clients/client-app',
    ];

    const result = await asScout()(BASE);

    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toEqual({
      error:
        'No account is allowed to work in project. Choose which accounts it may use in Settings → Runtimes.',
      code: 'ACCOUNT_REFUSED',
    });
    expect(claude.checkLaunchAccount).toHaveBeenCalledWith(
      expect.any(String),
      '/work/project',
      undefined
    );
    expectNothingStarted();
    // The row the handler saved before the launch is taken back.
    expect(runtimeRegistry.discardSessionSettings).toHaveBeenCalledTimes(1);
  });

  it('starts an unnamed launch when another account may work here (control)', async () => {
    rules.claudeCode.defaultAccountOnlyProjects = ['/clients/client-app'];
    const result = await asScout()(BASE);
    expect(result.isError).toBeUndefined();
    expect(dispatchMessage).toHaveBeenCalledTimes(1);
  });
});

describe('session_start — the starter’s saved record', () => {
  const PAGE = { kind: 'web' as const, host: 'example.com' };
  /** The started chat's record when its first turn was sent. */
  let atDispatch: unknown;

  beforeEach(() => {
    setEverOutsideDb(createTestDb());
    vi.mocked(dispatchMessage).mockImplementationOnce(async (opts) => {
      atDispatch = everOutsideOf(opts.sessionId);
      return {
        accepted: true,
        canonicalId: `canon-${opts.sessionId}`,
        outcome: { kind: 'started', messageId: 'm-1' },
        queued: false,
        queuePosition: 0,
      } as never;
    });
  });
  afterEach(() => setEverOutsideDb(undefined));

  /** Start a chat from `starter`; the id it settled on. */
  async function startFrom(starter: string): Promise<string> {
    const result = await createSessionStartHandler(makeDeps(), () => ({
      agentPath: AGENT_HOME,
      sessionId: starter,
      runtime: 'claude-code',
      permissionMode: 'acceptEdits',
    }))({ ...BASE, account: 'work' });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    return payloadOf(result).sessionId as string;
  }

  it('goes to the chat before its first turn, and to the id it settles on; it marks nothing', async () => {
    addEverOutside('starter-with-page', [PAGE]);
    const started = await startFrom('starter-with-page');
    expect(started).toMatch(/^canon-/);
    expect(atDispatch).toEqual([PAGE]);
    expect(everOutsideOf(started)).toEqual([PAGE]);
    expect(roomTurnReadOutsideWords(started)).toBe(false);
  });

  it('leaves a chat started from one with no record with none', async () => {
    const started = await startFrom('starter-with-none');
    expect(atDispatch).toEqual([]);
    expect(everOutsideOf(started)).toEqual([]);
  });
});
