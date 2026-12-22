/**
 * The dispatcher tells the turn seam what a carried hold read from (spec `fewer-asks` §8.2), by
 * the very message id the runtime is handed, so the seam can match the two. Driven through the
 * real dispatcher over a real SQLite queue, as `message-dispatcher-chat-messages.test.ts` does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  dispatchMessage,
  resetMessageDispatcher,
  setQueuedChatHoldResolver,
} from '../message-dispatcher.js';
import { setCarriedLaunchNote } from '../message-dispatcher/state.js';
import { MessageQueueStore, setMessageQueueStore } from '../message-queue-store.js';
import { disposeProjector, getOrCreateProjector } from '../session-state-projector.js';

const CHAT_A = 'chat:chat-a';
const SOURCES = { sources: [{ kind: 'connector' as const, connectionId: 'connection-c' }] };

let runtime: FakeAgentRuntime;
let session: string;
let counter = 0;

function send(clientId: string, extra: Record<string, unknown> = {}) {
  return dispatchMessage({
    origin: { kind: 'interactive' },
    sessionId: session,
    clientId,
    content: 'hello',
    projector: getOrCreateProjector(session),
    runtime,
    ...extra,
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

function quickTurn() {
  return async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'done', data: {} } as StreamEvent;
  };
}

/** The message id the runtime was handed on its nth turn. */
const messageIdOfCall = (n: number) =>
  (runtime.sendMessage.mock.calls[n]![2] as { messageId?: string }).messageId;

beforeEach(() => {
  counter += 1;
  session = `00000000-0000-4000-8000-ca55${String(counter).padStart(8, '0')}`;
  setMessageQueueStore(new MessageQueueStore(createTestDb()));
  runtime = new FakeAgentRuntime();
  runtime.getInternalSessionId.mockReturnValue(undefined);
});

afterEach(async () => {
  await settle();
  setQueuedChatHoldResolver(undefined);
  setCarriedLaunchNote(undefined);
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  disposeProjector(session);
  vi.restoreAllMocks();
});

describe('what a carried hold read from reaches the turn seam', () => {
  it('names the sources, by the message id the runtime gets, and still marks the turn', async () => {
    const note = vi.fn();
    setCarriedLaunchNote(note);
    setQueuedChatHoldResolver(() => SOURCES);
    runtime.withScenarios([quickTurn()]);

    await send(CHAT_A);
    await settle();

    expect(note).toHaveBeenCalledTimes(1);
    expect(note).toHaveBeenCalledWith(messageIdOfCall(0), session, SOURCES, false);
    const opts = runtime.sendMessage.mock.calls[0]![2] as { carriedMarks?: unknown };
    expect(opts.carriedMarks).toEqual({ outsider: true });
  });

  it('says something else marks the launch when the caller carries a mark of its own', async () => {
    const note = vi.fn();
    setCarriedLaunchNote(note);
    setQueuedChatHoldResolver(() => SOURCES);
    runtime.withScenarios([quickTurn()]);

    await send(CHAT_A, { carriedMarks: { outsider: true } });
    await settle();

    expect(note).toHaveBeenCalledWith(messageIdOfCall(0), session, SOURCES, true);
  });

  it('notes no hold for a row that carried none', async () => {
    const note = vi.fn();
    setCarriedLaunchNote(note);
    setQueuedChatHoldResolver(() => false);
    runtime.withScenarios([quickTurn()]);

    await send(CHAT_A);
    await settle();

    expect(note).toHaveBeenCalledWith(messageIdOfCall(0), session, false, false);
  });
});
