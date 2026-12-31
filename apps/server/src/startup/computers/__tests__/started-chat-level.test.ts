/**
 * @vitest-environment node
 *
 * A chat an agent starts at Plan from outside any chat, through `/mcp`, when that
 * agent runs on another computer (spec `space-computer-contract` §5.2; step
 * W18): the rules the home signs hold its first turn, and the next, to Plan. The
 * real start, over the home startup composes and a computer on the wire
 * (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import type { AgentRuntime, PermissionStop } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { initBoundary } from '../../../lib/boundary.js';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import { configManager } from '../../../services/core/config-manager.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../../services/core/turn-power/chat-rise-facts.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
} from '../../../services/conversations/chat-origin/__tests__/starter-rows.fixture.js';
import { externalStart } from '../../../services/conversations/chat-messages/spin-off/__tests__/session-start-capability.fixture.js';
import { setSpinOffTurnPort } from '../../../services/conversations/chat-messages/startup/spin-off-startup.js';
import { handOverTurn, turnPort } from '../../../services/runs/index.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { registerClaudeCodeFacts } from '../../register-claude-code-facts.js';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  // Unregistered, the protected-path policy refuses every folder.
  registerClaudeCodeFacts();
  runtimeRegistry.setDb(home.db);
  setChatRiseFacts(createChatRiseFacts(home.db));
  runtimeRegistry.register({
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    getInternalSessionId: () => undefined,
    renameSession: async () => undefined,
  } as unknown as AgentRuntime);
  setSessionStartedByStore(new SessionStartedByStore(home.db));
  setSpinOffTurnPort({ handOver: handOverTurn, port: turnPort });
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  setSpinOffTurnPort(undefined);
  setSessionStartedByStore(undefined);
  setChatRiseFacts(null);
  home?.stop();
  vi.useRealTimers();
});

/** The level each run was signed at, first copy first, as `box` reads them. */
function signedLevels(box: LinkedBox) {
  const copies: RulesCopy[] = [];
  const saw = (text: string) => {
    const read = readRulesCopy(new TextEncoder().encode(text));
    if (read.ok) copies.push(read.copy);
  };
  // The home's own puts come through `handle`, and its renewals through `put`.
  const handle = box.rules.handle.bind(box.rules);
  vi.spyOn(box.rules, 'handle').mockImplementation((frame, emit) => {
    if (frame.request.op === 'rules.put') saw(frame.request.copy);
    handle(frame, emit);
  });
  const put = box.rules.put.bind(box.rules);
  vi.spyOn(box.rules, 'put').mockImplementation((signed, arrivedAt) => {
    saw(signed.copy);
    return put(signed, arrivedAt);
  });
  return (runId: string) =>
    copies.filter((copy) => copy.runId === runId).map((copy) => copy.rules.level);
}

/** The agent starts a chat through `/mcp`; the chat and its first run, taken by `box`. */
async function startFromOutside(box: LinkedBox, agentId: string, permissionMode?: string) {
  const agentPath = home.homeOf(agentId);
  const meshCore = {
    getProjectPath: () => agentPath,
    listWithPaths: () => [{ id: agentId, name: 'prober', projectPath: agentPath }],
  };
  const start = externalStart({ meshCore } as unknown as AgentToolDeps, {
    agentPath,
    displayName: 'Prober',
    createdAt: new Date().toISOString(),
  });
  const before = box.starts().length;
  const answer = await home.answer(
    start({ prompt: 'Tidy the workshop.', cwd: agentPath, permissionMode })
  );
  const { sessionId: chat } = JSON.parse(answer.content[0]!.text) as { sessionId?: string };
  expect(chat, answer.content[0]!.text).toBeDefined();
  await home.until(() => box.starts().length > before, 60_000);
  const { runId, sessionId } = box.starts().at(-1)!.run;
  expect(sessionId).toBe(chat);
  return { runId, chat: sessionId, agentId };
}

/** The first turn from start to end, then a second in the same chat; both runs. */
async function twoTurns(box: LinkedBox, agentId: string, permissionMode?: string) {
  const first = await startFromOutside(box, agentId, permissionMode);
  await home.begin(box, first);
  await home.answer(box.fact({ kind: 'ended', runId: first.runId, ending: 'completed' } as never));
  await home.settle();
  const next = await home.turn(box, agentId, { chat: first.chat });
  return [first.runId, next.runId];
}

/**
 * Every agent's Files & commands level until a person sets its own: a new install's is Full.
 *
 * @param stop - The level, or `null` for none set anywhere.
 */
function everyAgentAt(stop: PermissionStop | null) {
  configManager.set('runtimes', { ...configManager.get('runtimes'), defaultTrustStop: stop });
}

it.each([
  { when: 'no level is set for its agent', everyone: null, asked: undefined },
  { when: 'it asked for Plan', everyone: 'autonomy', asked: 'plan' },
] as const)(
  'signs a started chat’s first turn and the next at Plan when $when',
  async ({ everyone, asked }) => {
    everyAgentAt(everyone);
    const { a, agentId } = await home.twoComputers();
    const levelsOf = signedLevels(a);
    for (const runId of await twoTurns(a, agentId, asked)) {
      const levels = levelsOf(runId);
      expect(levels.length).toBeGreaterThan(0);
      expect(levels).toEqual(levels.map(() => levelOfMode(MODES, 'plan')));
    }
  }
);
