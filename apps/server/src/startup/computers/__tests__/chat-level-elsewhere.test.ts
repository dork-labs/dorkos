/**
 * @vitest-environment node
 *
 * A chat's own level on another computer (spec `space-computer-contract` §5.2,
 * §5.6; step W18): the rules the home signs hold a run to the level on its
 * chat's row too, for the chat's first turn and every later one. Over the home
 * startup composes and a computer on the wire (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import { readRulesCopy, type RulesCopy } from '@dorkos/shared/wire/rules';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../../services/core/turn-power/chat-rise-facts.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  runtimeRegistry.setDb(home.db);
  setChatRiseFacts(createChatRiseFacts(home.db));
  // The agent's own runtime, whose modes this home reads a level through.
  runtimeRegistry.register({
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
  } as unknown as AgentRuntime);
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  setChatRiseFacts(null);
  home?.stop();
  vi.useRealTimers();
});

const PLAN = levelOfMode(MODES, 'plan');

/** Every rules copy a computer is sent, as it reads them. */
function copiesTo(box: LinkedBox): RulesCopy[] {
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
  return copies;
}

it('holds a chat’s first turn and its next one to the level the chat was started at', async () => {
  const { a, agentId } = await home.twoComputers();
  const copies = copiesTo(a);
  const levelOf = (runId: string) => copies.find((copy) => copy.runId === runId)?.rules.level;
  // A chat nobody set a level on follows its agent's: Full on a new install.
  const plain = await home.turn(a, agentId);
  expect(levelOf(plain.runId)).toEqual(levelOfMode(MODES, 'bypassPermissions'));

  const chat = randomUUID();
  await runtimeRegistry.saveSessionSettings(chat, { permissionMode: 'plan' });
  const first = await home.turn(a, agentId, { chat });
  const next = await home.turn(a, agentId, { chat, background: 'bash-1' });
  expect([levelOf(first.runId), levelOf(next.runId)]).toEqual([PLAN, PLAN]);
  // What the turn left going is held to it too.
  const left = copies.filter((copy) => copy.phase === 'background');
  expect(left.map((copy) => [copy.runId, copy.rules.level])).toEqual([[next.runId, PLAN]]);
});

it('still holds it after its agent moved away and back, and holds a chat started where it moved', async () => {
  const { a, b, agentId } = await home.twoComputers();
  const copies = [copiesTo(a), copiesTo(b)];
  const levelOf = (runId: string) =>
    copies.flat().find((copy) => copy.runId === runId)?.rules.level;
  const atPlan = async () => {
    const chat = randomUUID();
    await runtimeRegistry.saveSessionSettings(chat, { permissionMode: 'plan' });
    return chat;
  };
  const chat = await atPlan();
  await home.turn(a, agentId, { chat });

  expect(home.move(agentId, b).ok).toBe(true);
  const there = await home.turn(b, agentId, { chat: await atPlan() });
  expect(levelOf(there.runId)).toEqual(PLAN);

  expect(home.move(agentId, a).ok).toBe(true);
  const back = await home.turn(a, agentId, { chat });
  expect(levelOf(back.runId)).toEqual(PLAN);
});
