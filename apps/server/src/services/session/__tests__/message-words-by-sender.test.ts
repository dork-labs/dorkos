/**
 * Whether a message's words go as typed is decided by who sent it on every way into a chat: a turn
 * it starts, a turn it joins, a note staged for the next one, and a row a restart left behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';

import {
  adoptQueuedMessages,
  deliverStage,
  deliverSteer,
  dispatchMessage,
  resetMessageDispatcher,
} from '../message-dispatcher.js';
import { commandIntentTurns } from '../message-dispatcher/turn-deps.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { boundToAgentLevel } from '../../core/turn-power/agent-level-bound.js';
import { setContinuationHoldDb } from '../../core/turn-power/continuation-hold.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import { disposeProjector, getOrCreateProjector } from '../session-state-projector.js';

const MARKED = { carriedMarks: { outsider: true } } as const;
const KEY_ACT = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;

const OWNER = { turnStarter: 'person' } as const;
const FULL_KEY = { wordsFrom: 'program', permissionCeiling: FULL, ...MARKED } as const;
const ACT_KEY = { wordsFrom: 'program', permissionCeiling: KEY_ACT, ...MARKED } as const;
const TRUSTED_KEY = { wordsFrom: 'program', permissionCeiling: KEY_ACT } as const;
const NOBODY = { permissionCeiling: KEY_ACT, ...MARKED } as const;

let fake: FakeAgentRuntime;
let runtime: AgentRuntime;
let queue: MessageQueueStore;
let session: string;
let release: () => void;

const turn = (hold?: Promise<void>) =>
  async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
    await hold;
    yield { type: 'done', data: {} } as StreamEvent;
  };

const send = (
  content: string,
  sender: Partial<Parameters<typeof dispatchMessage>[0]>,
  disposition?: 'steer' | 'stage'
) =>
  dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: session,
    clientId: `window-${content}`,
    content,
    projector: getOrCreateProjector(session),
    runtime,
    ...(disposition ? { disposition } : {}),
    ...sender,
  });

/** Whether the runtime was told `content` goes as typed, whichever way it got there. */
async function asTyped(content: string): Promise<boolean> {
  const joined = () => fake.deliverIntoTurn.mock.calls.find((call) => call[1] === content);
  const started = () => fake.sendMessage.mock.calls.find((call) => call[1] === content);
  await vi.waitFor(() => expect(joined() ?? started()).toBeDefined());
  return (joined()?.[2] ?? started()?.[2])?.asTyped === true;
}

beforeEach(() => {
  session = crypto.randomUUID();
  const db = createTestDb();
  setContinuationHoldDb(db);
  queue = new MessageQueueStore(db);
  setMessageQueueStore(queue);
  fake = new FakeAgentRuntime();
  fake.getInternalSessionId.mockReturnValue(undefined);
  fake.getCapabilities.mockReturnValue(CLAUDE_CODE_CAPABILITIES);
  const hold = new Promise<void>((resolve) => (release = resolve));
  fake.withScenarios([turn(hold), turn(), turn()]);
  runtime = recordTurnLevels(fake, () => 'bypassPermissions');
});

afterEach(async () => {
  release();
  await vi.waitFor(() => expect(fake.isTurnOpen(session)).toBe(false));
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  setContinuationHoldDb(undefined);
  disposeProjector(session);
});

describe('a message’s words, by who sent it', () => {
  it.each([
    ['the owner', OWNER, true],
    ['a key at Full', FULL_KEY, true],
    ['a key below Full', ACT_KEY, false],
    ['that key, its words trusted', TRUSTED_KEY, false],
    ['a caller with no key of its own', NOBODY, false],
    ['a mini app or a watcher', { wordsFrom: 'outside', ...MARKED }, false],
  ] as const)('%s, starting a turn, joining one and staging', async (_who, sender, typed) => {
    // The turn that runs is a Full key’s: nobody who joins it is read as that key.
    await send('running', FULL_KEY);
    expect(await asTyped('running')).toBe(true);
    await send('joins', sender, 'steer');
    await send('stages', sender, 'stage');
    await send('waits', sender);
    release();
    for (const content of ['joins', 'stages', 'waits']) {
      expect(await asTyped(content), content).toBe(typed);
    }
  });

  it.each([
    ['the owner on the web relay', { turnStarter: 'person' }, true],
    ['another of the owner’s agents', { turnStarter: 'agent-message' }, true],
    ['a key at Full', FULL_KEY, true],
    ['a key below Full', ACT_KEY, false],
    ['an agent passing on marked work', MARKED, false],
  ] as const)('%s, in a chat whose last turn was marked', async (_who, sender, typed) => {
    release();
    await send('marks the chat', NOBODY);
    await vi.waitFor(() => expect(fake.isTurnOpen(session)).toBe(false));
    // The chat's own mark joins the turn, whoever sent it.
    await dispatchMessage({
      origin: { kind: 'session-relay' },
      sessionId: session,
      clientId: 'relay:made-up',
      content: 'next',
      projector: getOrCreateProjector(session),
      runtime,
      ...sender,
    });
    expect(await asTyped('next')).toBe(typed);
    const next = fake.sendMessage.mock.calls.find((call) => call[1] === 'next');
    expect(next?.[2]?.carriedMarks?.outsider).toBe(true);
  });

  it('goes as typed from the owner to an agent held to a lower level', async () => {
    // An agent that cannot be read holds its turns to the runtime's default, whoever sends.
    runtime = boundToAgentLevel(runtime, {
      storedModeOf: () => 'bypassPermissions',
      recordedAgentOf: () => Promise.reject(new Error('unreadable')),
    });
    await send('hello', OWNER);
    expect(await asTyped('hello')).toBe(true);
    const sent = fake.sendMessage.mock.calls.find((call) => call[1] === 'hello');
    expect(sent?.[2]?.permissionCeiling).toBeDefined();
  });

  it.each([
    ['the owner', OWNER, true],
    ['a key below Full', ACT_KEY, false],
  ] as const)('%s, with a command’s instructions', (_who, sender, typed) => {
    void commandIntentTurns(fake).executeCommandIntent(session, 'compact', sender);
    expect(fake.executeCommandIntent.mock.calls[0]?.[2]?.asTyped === true).toBe(typed);
  });

  it('goes as words only on a steer or a stage nobody spoke for', async () => {
    const base = { sessionId: session, clientId: 'window-a', runtime };
    await deliverSteer({ ...base, content: 'steer', messageId: 'steer-1' });
    await deliverStage({ ...base, content: 'stage', messageId: 'stage-1' });
    expect(await asTyped('steer')).toBe(false);
    expect(await asTyped('stage')).toBe(false);
  });

  it.each([
    ['the owner', OWNER, true],
    ['a key below Full', ACT_KEY, false],
    ['that key, its words trusted', TRUSTED_KEY, false],
    ['a caller with no key of its own', NOBODY, false],
  ] as const)('%s, still waiting when the server restarts', async (_who, sender, typed) => {
    await send('running', OWNER);
    await send('waits', sender);
    // A restart leaves the row and nothing else.
    resetMessageDispatcher();
    release();
    await vi.waitFor(() => expect(fake.isTurnOpen(session)).toBe(false));
    const projector = getOrCreateProjector(session);
    adoptQueuedMessages({ sessionId: session, projector, runtime });
    expect(await asTyped('waits')).toBe(typed);
    expect(queue.list(session)).toEqual([]);
  });

  it.each([
    ['interactive', undefined],
    ['extension-message', 'outside'],
  ] as const)('sent as %s, keeps who wrote it past a restart', async (kind, wordsFrom) => {
    await send('running', OWNER);
    await send('waits', { ...(wordsFrom ? { wordsFrom } : {}), origin: { kind } });
    resetMessageDispatcher();
    release();
    await vi.waitFor(() => expect(fake.isTurnOpen(session)).toBe(false));
    adoptQueuedMessages({ sessionId: session, projector: getOrCreateProjector(session), runtime });
    await asTyped('waits');
    const sent = fake.sendMessage.mock.calls.find((call) => call[1] === 'waits');
    expect(sent?.[2]?.wordsFrom).toBe(wordsFrom);
  });
});
