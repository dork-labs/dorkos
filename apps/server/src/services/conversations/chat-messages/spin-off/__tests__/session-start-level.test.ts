/**
 * The level `session_start` reports is the level the new chat's turn runs at,
 * from `/mcp` and from inside a chat: in its answer, in the Activity entry and
 * on the chat's own start record.
 *
 * The real tool on both servers, the real runtime registry over a test
 * database, and a turn through its real registration seam; only the runtime
 * and the computer's dispatch are stood in, and the runtime launches the way
 * Claude Code does (`turnPermissionMode`). Nothing of ours is mocked.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, MessageOpts, PermissionStop } from '@dorkos/shared/agent-runtime';
import { writeManifest } from '@dorkos/shared/manifest';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { testRunOpts } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { initBoundary } from '../../../../../lib/boundary.js';
import { registerClaudeCodeFacts } from '../../../../../startup/register-claude-code-facts.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import { runtimeRegistry } from '../../../../core/runtime-registry.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../../../core/turn-power/chat-rise-facts.js';
import { newChatMode } from '../../../../core/turn-power/new-chat-mode.js';
import { StartWorkService, setStartWorkService } from '../../../../extensions/start-work.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { turnPermissionMode } from '../../../../runtimes/claude-code/turn-permission.js';
import { CODEX_CAPABILITIES } from '../../../../runtimes/codex/runtime-constants.js';
import { DOE_CAPABILITIES } from '../../../../runtimes/doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../../runtimes/opencode/runtime-constants.js';
import {
  handOverTurn,
  installRunRecord,
  turnPort,
  uninstallRunRecord,
} from '../../../../runs/index.js';
import { createComputerTurnPort } from '../../../../session/turn-port/computer-turn-port.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../../../chat-origin/__tests__/starter-rows.fixture.js';
import { setSpinOffTurnPort } from '../../startup/spin-off-startup.js';
import { externalStart, inSessionStart } from './session-start-capability.fixture.js';

registerClaudeCodeFacts();

const AGENT_ID = '01KSCVTAGENT00000000000001';
const FULL = 'bypassPermissions';

let root: string;
let home: string;
let cwd: string;
let starts: SessionStartedByStore;
/** The mode each chat's turn launched at. */
let ranAt: Map<string, string>;
const activity = vi.fn(async (_entry: { metadata: Record<string, unknown> }) => undefined);

const deps = () =>
  ({
    meshCore: {
      listWithPaths: () => [
        { id: AGENT_ID, name: 'scout', displayName: 'Scout', projectPath: home },
      ],
    },
    activityService: { emit: activity },
  }) as unknown as AgentToolDeps;

/** What a person set the agent's Files & commands to. */
const agentLevelIs = (stop: PermissionStop) =>
  initPermissionGate({ readAgentPermissions: async () => ({ filesAndCommands: stop }) });

/** A runtime that launches as Claude Code does, and notes the mode. */
function launchingRuntime(): AgentRuntime {
  const runtime = new FakeAgentRuntime('claude-code');
  runtime.getCapabilities.mockReturnValue(CLAUDE_CODE_CAPABILITIES);
  runtime.sendMessage.mockImplementation(async function* (
    sessionId: string,
    _content: unknown,
    opts?: MessageOpts
  ): AsyncGenerator<StreamEvent> {
    ranAt.set(
      sessionId,
      turnPermissionMode({
        permissionMode: runtimeRegistry.storedPermissionModeOf(sessionId) ?? 'default',
        ...(opts?.levelPermissionMode ? { turnLevelMode: opts.levelPermissionMode } : {}),
        ...(opts?.permissionCeiling ? { turnPermissionCeiling: opts.permissionCeiling } : {}),
      })
    );
    yield { type: 'done', data: { sessionId } } as unknown as StreamEvent;
  });
  return runtime as unknown as AgentRuntime;
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'session-start-level-')));
  home = path.join(root, 'scout');
  cwd = path.join(root, 'work');
  mkdirSync(home);
  mkdirSync(cwd);
  vi.stubEnv('HOME', root);
  await initBoundary(root);
  await writeManifest(home, {
    id: AGENT_ID,
    name: 'scout',
    description: '',
    runtime: 'claude-code',
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: '2026-12-01T00:00:00.000Z',
    registeredBy: 'a-person',
    personaEnabled: true,
    mcpServers: [],
    workspace: { mode: 'home' },
  } as Parameters<typeof writeManifest>[1]);
  registerTestHomes([home]);
  ranAt = new Map();
  activity.mockClear();

  const db = createTestDb();
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(launchingRuntime());
  setChatRiseFacts(createChatRiseFacts(db));
  starts = new SessionStartedByStore(db);
  setSessionStartedByStore(starts);
  setStartWorkService(
    new StartWorkService({
      store: starts,
      projects: { rootWithin: vi.fn(), listForExtension: vi.fn(), list: vi.fn() },
      extensionName: (id) => id,
      runningSessionIds: () => [],
    })
  );
  const computer = createComputerTurnPort({
    meshCore: () => ({ getProjectPath: () => home, ...deps().meshCore }) as never,
    roomSessionPlace: () => undefined,
    // The launch's own steps that matter here: bind the chat to its agent, then send the turn.
    dispatch: async (opts) => {
      await runtimeRegistry.persistSessionRuntime(
        opts.sessionId,
        'claude-code',
        { kind: 'agent-launch', launchedBy: AGENT_ID },
        home
      );
      const turn = runtimeRegistry.get('claude-code').sendMessage(
        opts.sessionId,
        'hi',
        testRunOpts({
          cwd,
          forAgent: home,
          ...(opts.permissionCeiling ? { permissionCeiling: opts.permissionCeiling } : {}),
        })
      );
      for await (const _event of turn) {
        // drain
      }
      return {
        accepted: true,
        canonicalId: opts.sessionId,
        outcome: { kind: 'started', messageId: 'm-1' },
        queued: false,
        queuePosition: 0,
      } as never;
    },
  });
  installRunRecord(db, {
    epoch: '01BOOTEPOCHSTARTLEVEL00000',
    computer: () => computer,
    agentHome: () => () => home,
  });
  setSpinOffTurnPort({ handOver: handOverTurn, port: turnPort });
});

afterEach(() => {
  setSpinOffTurnPort(undefined);
  uninstallRunRecord();
  setStartWorkService(undefined);
  setSessionStartedByStore(undefined);
  setChatRiseFacts(null);
  resetPermissionGate();
  clearTestHomes();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** Start a chat with `call`, and read back every level it states beside the one it ran at. */
async function levelsOf(
  call: (args: object) => Promise<{ isError?: boolean; content: { text: string }[] }>,
  permissionMode: string
) {
  const result = await call({ prompt: 'Fix the flaky test', cwd, permissionMode });
  const body = JSON.parse(result.content[0]!.text);
  expect(result.isError, result.content[0]!.text).toBeUndefined();
  return {
    ran: ranAt.get(body.sessionId),
    answer: body.permission,
    activity: activity.mock.calls[0]![0].metadata.permissionMode,
    record: starts.get(body.sessionId),
  };
}

const external = () =>
  externalStart(deps(), {
    agentPath: home,
    displayName: 'Scout',
    createdAt: '2026-12-01T00:00:00.000Z',
  });

const inChat = async (mode: string) => {
  const start = await inSessionStart(deps(), home, {
    eventQueue: [],
    cwd: home,
    sdkSessionId: 'parent-chat',
    permissionMode: mode,
  });
  return (args: object) => start(args, {});
};

describe('the level a started chat reports', () => {
  // Codex starts a turn at the agent's level; OpenCode and Doe start it at the saved mode.
  it.each([
    ['codex', CODEX_CAPABILITIES, FULL],
    ['opencode', OPENCODE_CAPABILITIES, 'default'],
    ['doe', DOE_CAPABILITIES, 'default'],
  ] as const)('on %s is the one that runtime runs it at', async (type, capabilities, runs) => {
    const runtime = new FakeAgentRuntime(type);
    runtime.getCapabilities.mockReturnValue(capabilities);
    const start = { sessionId: 'new-chat', agentPath: home, cwd, savedMode: 'default' };
    const levelOf = async () => ({ stop: 'autonomy' as const, mode: FULL });
    expect(await newChatMode(runtime as unknown as AgentRuntime, start, levelOf)).toBe(runs);
  });

  it.each([
    ['autonomy', 'default', FULL],
    ['autonomy', 'plan', 'plan'],
    ['act', 'default', 'acceptEdits'],
    ['ask', 'default', 'default'],
  ] as const)(
    'from /mcp, an agent at %s naming %s: every report says %s, where the turn runs',
    async (stop, named, runs) => {
      agentLevelIs(stop);
      const levels = await levelsOf(external(), named);
      expect(levels.ran).toBe(runs);
      expect(levels.answer.mode).toBe(runs);
      expect(levels.activity).toBe(runs);
    }
  );

  it.each([
    ['autonomy', FULL, 'default', FULL, true],
    ['autonomy', FULL, 'plan', 'plan', false],
    ['autonomy', 'acceptEdits', 'default', FULL, false],
    ['act', 'acceptEdits', 'default', 'acceptEdits', true],
  ] as const)(
    'from a chat of an agent at %s, itself at %s, naming %s: every report says %s',
    async (stop, own, named, runs, same) => {
      agentLevelIs(stop);
      const levels = await levelsOf(await inChat(own), named);
      expect(levels.ran).toBe(runs);
      expect(levels.answer).toMatchObject({ mode: runs, callerMode: own, sameAsCaller: same });
      expect(levels.activity).toBe(runs);
      expect(levels.record).toMatchObject({
        permissionMode: runs,
        starterPermissionMode: own,
        permissionSameAsStarter: same,
      });
    }
  );
});
