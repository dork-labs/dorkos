/**
 * Words a person typed while every agent program was busy start on their own
 * after a restart, in the order they were typed. Tier A: the restart harness
 * and the real sweep `after-listen` runs; the program line is a double.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import {
  installPauseService,
  resetAgentPause,
} from '../../mesh/pause/__tests__/pause-service.fixtures.js';
import { holdPausesOnThisComputer } from '../../session/turn-port/pause/__tests__/pause-face.fixture.js';
import { resumeStrandedChatQueues } from '../../extensions/agent-send/agent-send-defaults.js';
import { askWith } from '../../session/__tests__/launch-ask.fixture.js';
import { dispatchMessage } from '../../session/message-dispatcher.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { getOrCreateProjector } from '../../session/session-state-projector.js';
import {
  AGENT,
  boot,
  h,
  kill,
  pass,
  settle,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

const PERSON_WINDOW = 'web-demo';
const PERSON = { accountId: 'install:demo', kind: 'person', name: 'Owner' } as const;
let undoPauses: (() => void) | undefined;
let asks: TurnSlotAsk[];
let programFree: boolean;

/** Somebody's own words, typed into the chat's window. */
async function type(content: string, clientId = PERSON_WINDOW): Promise<void> {
  await dispatchMessage({
    origin: { kind: clientId === PERSON_WINDOW ? 'interactive' : 'chat-message' },
    sessionId: h.sessionId,
    clientId,
    content,
    projector: getOrCreateProjector(h.sessionId, AGENT.home),
    runtime: h.inner,
    cwd: AGENT.home,
  });
  await settle();
}

/** The same, sent a little over a day ago. */
async function typeOverADayAgo(content: string): Promise<void> {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 25 * 60 * 60_000);
  try {
    await type(content);
  } finally {
    clock.mockRestore();
  }
}

/** The process dies and the next one starts, its queues resumed as after-listen does. */
async function restart(): Promise<void> {
  asks = [];
  kill();
  boot();
  await pass();
  await sweep();
}

/** The sweep that resumes chats' queues. */
async function sweep(): Promise<number> {
  const resumed = await resumeStrandedChatQueues({
    meshCore: () => ({ listWithPaths: () => [{ projectPath: AGENT.home }] as never }),
    cwdOf: async () => AGENT.home,
    ask: askWith({
      resolveWithRoom: async (request) => ({ cwd: request.cwd ?? AGENT.home, rung: 'explicit' }),
    }),
    waitReasonOf: (id) => h.record!.port.runOfQueueRow(id)?.waitReason,
  });
  await settle();
  return resumed;
}

/** A program comes free: whoever waits gets it. */
async function free(): Promise<void> {
  programFree = true;
  for (const ask of asks.splice(0)) if (ask.isWanted()) ask.onAnswer(() => undefined);
  await settle();
}

beforeEach(async () => {
  await setUpHarness();
  asks = [];
  programFree = false;
  (h.inner as AgentRuntime).claimTurnSlot = (_chat, ask) => {
    if (programFree) return { ready: true, release: () => undefined };
    asks.push(ask);
    return { ready: false, cancel: () => void (asks = asks.filter((a) => a !== ask)) };
  };
  boot();
});

afterEach(async () => {
  resetAgentPause();
  undoPauses?.();
  undoPauses = undefined;
  await tearDownHarness();
});

/** The pause switch, over the harness's one agent. */
function pauseSwitch() {
  undoPauses = holdPausesOnThisComputer();
  return installPauseService({ db: h.db, runtimes: () => runtimeRegistry.listRuntimes() });
}

it('keeps waiting after the restart, then runs once each, oldest first', async () => {
  await type('what is the total?');
  await type('and last month?');

  await restart();
  expect(h.answered).toEqual([]);
  expect(asks).toHaveLength(1);
  await free();
  expect(h.answered).toEqual(['what is the total?', 'and last month?']);

  await restart();
  expect(h.answered).toHaveLength(2);
});

it('runs on the account its send was let go on, which only the record kept', async () => {
  await type('what is the total?');
  const { store } = h.record!;
  const [waiting] = store.listForChat(h.sessionId);
  store.annotate(waiting!.id, { accountRef: 'meadow' });

  await restart();
  await free();
  expect(h.answered).toEqual(['what is the total?']);
  expect(h.inner.sendMessage.mock.calls[0]![2]).toMatchObject({ accountHint: 'meadow' });
});

it('leaves a row that was not waiting for an agent for the next Send', async () => {
  programFree = true;
  getMessageQueueStore()!.enqueue({
    sessionId: h.sessionId,
    content: 'typed behind a busy turn',
    clientId: PERSON_WINDOW,
  });
  await restart();
  expect(h.answered).toEqual([]);
});

it('does not send words a pause held when typed words beside them were waiting', async () => {
  const pauses = pauseSwitch();
  await pauses.pause(AGENT.id, PERSON, 'demo pause');
  await type('held for me');
  pauses.resume(AGENT.id, PERSON);
  await type('typed later');
  expect(asks).toHaveLength(1);

  await restart();
  await free();
  expect(h.answered).toEqual(['typed later']);
});

it('leaves waiting words for the next Send once a pause outlived a restart', async () => {
  const pauses = pauseSwitch();
  await type('what is the total?');
  await type('and last month?');
  await pauses.pause(AGENT.id, PERSON, 'demo pause');
  await restart();
  pauses.resume(AGENT.id, PERSON);
  await sweep();
  await free();
  expect(h.answered).toEqual([]);

  await type('next words');
  expect([...h.answered].sort()).toEqual(['and last month?', 'next words', 'what is the total?']);
});

it('leaves words sent over a day ago for the next Send, even with a program free', async () => {
  await typeOverADayAgo('what is the total?');
  programFree = true;
  await restart();
  expect(await sweep()).toBe(0);
  expect(h.answered).toEqual([]);

  await type('next words');
  expect([...h.answered].sort()).toEqual(['next words', 'what is the total?']);
});

it('starts only the newer words of a chat that holds older ones too', async () => {
  await typeOverADayAgo('from the other day');
  await type('first today');
  await type('second today');
  await restart();
  await free();
  expect(h.answered).toEqual(['first today', 'second today']);
});
