/**
 * A chat message sent to a chat whose work already went on in a new chat
 * (DOR-5190): the sending agent is told the chat its message went to, or why it
 * could not follow the move.
 */
import { describe, expect, it } from 'vitest';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import { handOverChatMessage, type ChatTurnPort } from '../chat-turn-hand-over.js';

const OLD_CHAT = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const NEW_CHAT = '5a5a5a5a-0000-4000-8000-000000000001';
const RUN = '01M8VMYE0DF352QQNXQFGNMMM1';

function send(answer: HandOverNowAnswer) {
  const turns: ChatTurnPort = { handOver: async () => answer, port: () => undefined };
  return handOverChatMessage(turns, {
    fromSessionId: '3c9e6a7b-1d2f-4b8a-9c0e-5f6a7b8c9d0e',
    row: { id: 'msg-1', queueMessageId: RUN },
    sessionId: OLD_CHAT,
    content: 'Pick up where we left off.',
  });
}

describe('a chat message to a chat whose work went on elsewhere', () => {
  it('names the chat it waits in', async () => {
    await expect(
      send({ kind: 'waiting', runId: RUN, queuePosition: 1, sessionId: NEW_CHAT })
    ).resolves.toMatchObject({ kind: 'waiting', chatId: NEW_CHAT });
  });

  it('names the chat it was handed to', async () => {
    await expect(send({ kind: 'handed', runId: RUN, sessionId: NEW_CHAT })).resolves.toMatchObject({
      kind: 'handed',
      chatId: NEW_CHAT,
    });
  });

  it('says why when the move cannot be followed, and never points back at the same chat', async () => {
    const refused = send({ kind: 'refused', runId: RUN, reason: 'chat_moved' });
    await expect(refused).rejects.toMatchObject({
      code: 'NOT_ALLOWED',
      message: expect.stringContaining('went on in another chat'),
    });
    // A send to the agent's id reaches the DM chat the sender keeps, which may be this one.
    await expect(refused).rejects.toMatchObject({
      message: expect.not.stringContaining('agent’s id'),
    });
  });
});
