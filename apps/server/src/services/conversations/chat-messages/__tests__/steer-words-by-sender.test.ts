/**
 * A message one chat sends into another's running turn goes as typed only when the rows behind it
 * say nobody but the owner's own agents wrote it (`steerChatTurn`).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { senderCeilingJson } from '../chat-message-ceiling.js';
import { ChatMessageStore, setChatMessageStore } from '../chat-message-store.js';
import { steerChatTurn } from '../chat-message-wiring.js';

const LEVEL = { asks: 'never', reach: 'everything' } as const;
const KEY_ACT = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
const CHAT = 'receiving-chat';

let runtime: FakeAgentRuntime;
let store: ChatMessageStore;

beforeEach(() => {
  runtime = new FakeAgentRuntime();
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.getLockInfo.mockReturnValue({ clientId: 'window-a', acquiredAt: Date.now() });
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime);
  store = new ChatMessageStore(createTestDb());
  setChatMessageStore(store);
});

afterEach(() => {
  setChatMessageStore(undefined);
  vi.restoreAllMocks();
});

/** Save the row a sending chat leaves, held to a key's limit when it has one. */
function sentRow(keyLimitAtTurnEnd?: typeof KEY_ACT): void {
  const caller = { sessionId: 'sending-chat', agentPath: '/demo/sender' };
  store.insert({
    id: crypto.randomUUID(),
    toSessionId: CHAT,
    fromSessionId: caller.sessionId,
    fromAgentPath: caller.agentPath,
    fromAgentId: null,
    fromAgentName: 'Sender',
    fromChatTitle: null,
    kind: 'message',
    text: 'hello',
    summary: null,
    nonce: null,
    delivery: 'steer',
    status: 'queued',
    queueMessageId: 'steer-1',
    ceilingJson: senderCeilingJson(
      { turnLevelOf: () => LEVEL },
      { ...caller, ...(keyLimitAtTurnEnd ? { keyLimitAtTurnEnd } : {}) }
    ),
    replyToId: null,
  });
}

it.each<[string, () => void, true | undefined]>([
  ['the owner’s own agent', () => sentRow(), true],
  ['an agent working for a key below Full', () => sentRow(KEY_ACT), undefined],
  ['a message with no row behind it', () => undefined, undefined],
])('%s', async (_who, save, asTyped) => {
  save();
  await steerChatTurn(CHAT, 'hello', 'steer-1');
  expect(runtime.deliverIntoTurn).toHaveBeenCalledTimes(1);
  expect(runtime.deliverIntoTurn.mock.calls[0]![2].asTyped).toBe(asTyped);
});
