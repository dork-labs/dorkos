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
import { ceilingForCarryOn } from '../../../../core/turn-power/carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../../../../core/turn-power/chat-row/chat-turn-record.js';
import { newChatMode } from '../../../../core/turn-power/new-chat-mode.js';
import { StartWorkService, setStartWorkService } from '../../../../extensions/start-work.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import type { PendingInteraction } from '../../../../runtimes/claude-code/messaging/interaction-wait.js';
import { createCanUseTool } from '../../../../runtimes/claude-code/messaging/interactive-handlers.js';
import { turnPermissionMode } from '../../../../runtimes/claude-code/turn-permission.js';
import { setStartCardLevel } from '../../../../runtimes/start-card.js';
import { startCardLevelFor } from '../../../../core/operator/agent-tools/start-spin-off-capability.js';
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
import {
  externalStart,
  inSessionStart,
  startCardMode,
  startToolDeps,
} from './session-start-capability.fixture.js';

registerClaudeCodeFacts();

const AGENT_ID = '01KSCVTAGENT00000000000001';
const FULL = 'bypassPermissions';

let root: string;
let home: string;
let cwd: string;
let starts: SessionStartedByStore;
/** The mode each chat's turn launched at. */
let ranAt: Map<string, string>;
/** What Claude Code's own tool check does with a command in each chat's turn. */
let gated: Map<string, 'asks a person' | 'runs'>;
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

/** Claude Code's real tool check over a chat's session, set up as the turn's launch does. */
function claudeCheck(sessionId: string, opts: Partial<MessageOpts> | undefined) {
  const session = {
    permissionMode: runtimeRegistry.storedPermissionModeOf(sessionId) ?? 'default',
    ...(opts?.levelPermissionMode ? { turnLevelMode: opts.levelPermissionMode } : {}),
    ...(opts?.permissionCeiling ? { turnPermissionCeiling: opts.permissionCeiling } : {}),
    ...(opts?.runId ? { turnRunId: opts.runId } : {}),
    sdkSessionId: sessionId,
    cwd: home,
    pendingInteractions: new Map<string, PendingInteraction>(),
    eventQueue: [] as StreamEvent[],
  };
  const check = createCanUseTool(
    session as unknown as Parameters<typeof createCanUseTool>[0],
    { debug: vi.fn(), info: vi.fn() } as unknown as Parameters<typeof createCanUseTool>[1],
    undefined,
    async () => ({ identity: { agentPath: home } }),
    undefined,
    undefined,
    undefined,
    sessionId
  );
  return { session, check };
}

/** Put one command to Claude Code's real tool check. */
async function commandIn(sessionId: string, opts: MessageOpts | undefined) {
  const { session, check } = claudeCheck(sessionId, opts);
  const stop = new AbortController();
  const asked = new Promise<'asks a person'>((resolve) => {
    Object.assign(session, { eventQueueNotify: () => resolve('asks a person') });
  });
  const answer = check('Bash', { command: 'touch made-up' }, {
    signal: stop.signal,
    toolUseID: 'command',
  } as Parameters<typeof check>[2]);
  const ran = answer.then(({ behavior }) => (behavior === 'allow' ? 'runs' : 'asks a person'));
  gated.set(sessionId, await Promise.race([asked, ran]));
  stop.abort();
  await answer.catch(() => undefined);
}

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
    await commandIn(sessionId, opts);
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
  gated = new Map();
  activity.mockClear();

  const db = createTestDb();
  runtimeRegistry.setDb(db);
  setChatTurnRecordDb(db);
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
  setStartCardLevel(undefined);
  setSpinOffTurnPort(undefined);
  uninstallRunRecord();
  setStartWorkService(undefined);
  setSessionStartedByStore(undefined);
  setChatRiseFacts(null);
  setChatTurnRecordDb(undefined);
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

const inChat = async (mode: string, caller = 'parent-chat') => {
  const start = await inSessionStart(deps(), home, {
    eventQueue: [],
    cwd: home,
    sdkSessionId: caller,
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

describe('a chat started during an API key’s turn, by an agent at Full autonomy', () => {
  /** One turn in a chat, the way a launch sends it. */
  async function turnIn(chat: string, opts: Partial<MessageOpts>) {
    const send = testRunOpts({ cwd: home, forAgent: home, ...opts });
    for await (const _event of runtimeRegistry.get('claude-code').sendMessage(chat, 'hi', send)) {
      // drain
    }
  }

  const READ = { asks: 'always', reach: 'read', byKey: true } as const;
  const ASK = { asks: 'always', reach: 'edit', byKey: true } as const;
  const ACT = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
  const LEVELS = [
    ['Read only', READ, 'plan'],
    ['Ask first', ASK, 'default'],
    ['Act', ACT, 'acceptEdits'],
  ] as const;
  const newChats = (known: string[]) => [...ranAt.keys()].filter((chat) => !known.includes(chat));

  it.each(
    LEVELS.flatMap(([level, limit, runs]) => [
      { level, limit, runs, words: 'trusted', marks: {} },
      { level, limit, runs, words: 'not trusted', marks: { outsider: true as const } },
    ])
  )(
    'with the key at $level, its words $words: it runs at the key’s level, and so does what follows',
    async ({ limit, runs, marks }) => {
      agentLevelIs('autonomy');
      await turnIn('parent-chat', { permissionCeiling: limit, carriedMarks: marks });
      const levels = await levelsOf(await inChat(FULL), runs);
      const [child] = newChats(['parent-chat']);
      expect(levels.ran).toBe(runs);
      expect(levels.answer.mode).toBe(runs);
      expect(gated.get(child!)).toBe('asks a person');

      // The next turn DorkOS starts there by itself, then a chat that one starts.
      await turnIn(child!, ceilingForCarryOn(child!));
      expect(ranAt.get(child!)).toBe(runs);
      expect((await levelsOf(await inChat(FULL, child!), runs)).ran).toBe(runs);
      const [grandchild] = newChats(['parent-chat', child!]);
      expect(gated.get(grandchild!)).toBe('asks a person');
    }
  );

  it.each([
    ['a key at Full autonomy', { asks: 'never', reach: 'everything' }],
    ['a person', undefined],
  ] as const)('after a turn from %s it runs at its agent’s level, unasked', async (_who, limit) => {
    agentLevelIs('autonomy');
    await turnIn('parent-chat', limit ? { permissionCeiling: limit } : {});
    expect((await levelsOf(await inChat(FULL), 'default')).ran).toBe(FULL);
    expect(gated.get(newChats(['parent-chat'])[0]!)).toBe('runs');
  });

  it.each([
    // Codex cannot stop to ask, so Act there is its read-only mode, which is its `default`.
    ['codex', CODEX_CAPABILITIES, 'default'],
    ['opencode', OPENCODE_CAPABILITIES, 'acceptEdits'],
    ['doe', DOE_CAPABILITIES, 'acceptEdits'],
  ] as const)(
    'on %s starts within the key’s level, whatever mode is saved',
    async (type, caps, atAct) => {
      const runtime = new FakeAgentRuntime(type);
      runtime.getCapabilities.mockReturnValue(caps);
      const levelOf = async () => ({ stop: 'autonomy' as const, mode: FULL });
      const start = { sessionId: 'new-chat', agentPath: home, cwd, savedMode: FULL };
      for (const [limit, runs] of [
        [READ, 'default'],
        [ASK, 'default'],
        [ACT, atAct],
      ] as const) {
        const limited = { ...start, permissionCeiling: limit };
        expect(await newChatMode(runtime as unknown as AgentRuntime, limited, levelOf)).toBe(runs);
      }
    }
  );

  it('names on its card the level it will run at, and what was asked for any other turn', async () => {
    agentLevelIs('autonomy');
    const cardFor = async (permissionCeiling?: MessageOpts['permissionCeiling']) => {
      await turnIn('parent-chat', permissionCeiling ? { permissionCeiling } : {});
      const args = { prompt: 'x', cwd, permissionMode: 'default' };
      return startCardMode(deps(), home, 'parent-chat', args);
    };
    expect(await cardFor(ACT)).toBe('acceptEdits');
    expect(await cardFor(ASK)).toBe('default');
    expect(await cardFor()).toBe('default');
  });

  it('names the same level on Claude Code’s own card, and starts with what was asked', async () => {
    agentLevelIs('autonomy');
    setStartCardLevel(startCardLevelFor(() => startToolDeps(deps())));
    const args = { prompt: 'x', cwd, permissionMode: 'default' };
    const cardFor = async (permissionCeiling?: MessageOpts['permissionCeiling']) => {
      await turnIn('parent-chat', permissionCeiling ? { permissionCeiling } : {});
      const { session, check } = claudeCheck('parent-chat', {
        permissionCeiling: permissionCeiling ?? { asks: 'always', reach: 'edit' },
      });
      const answer = check('mcp__dorkos__session_start', args, {
        signal: new AbortController().signal,
        toolUseID: 'start',
      } as Parameters<typeof check>[2]);
      await vi.waitFor(() => expect(session.pendingInteractions.has('start')).toBe(true));
      const card = session.eventQueue.find((event) => event.type === 'approval_required')!;
      const shown = (card.data as { input: string }).input;
      const waiting = session.pendingInteractions.get('start')!;
      expect(waiting).toMatchObject({ snapshot: { input: shown } });
      (waiting.resolve as (yes: boolean) => void)(true);
      expect(await answer).toEqual({ behavior: 'allow', updatedInput: args });
      return JSON.parse(shown);
    };
    expect(await cardFor(ACT)).toEqual({ ...args, permissionMode: 'acceptEdits' });
    expect(await cardFor(ASK)).toEqual(args);
    expect(await cardFor()).toEqual(args);
    // When the level cannot be worked out, the card shows what was asked.
    setStartCardLevel(() => Promise.reject(new Error('made up')));
    expect(await cardFor(ACT)).toEqual(args);
    setStartCardLevel(undefined);
    expect(await cardFor(ACT)).toEqual(args);
  });

  it('puts up no card once the turn is stopped', async () => {
    const { session, check } = claudeCheck('parent-chat', { permissionCeiling: ACT });
    const stop = new AbortController();
    setStartCardLevel(async () => {
      stop.abort();
      return 'acceptEdits';
    });
    const answer = await check('mcp__dorkos__session_start', { prompt: 'x' }, {
      signal: stop.signal,
      toolUseID: 'start',
    } as Parameters<typeof check>[2]);
    expect(answer.behavior).toBe('deny');
    expect(session.eventQueue).toEqual([]);
  });
});
