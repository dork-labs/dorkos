/**
 * Running room turns for the team-writes tests, in chains started by whoever a test names.
 *
 * @module services/connectors/access/__tests__/team-write-turns
 */
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import type { StreamEvent } from '@dorkos/shared/types';
import { markRunningTurnOutsider, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { noteRoomChainOrigin } from '../../../core/turn-power/turn-start-marks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { AGENT } from './allowance-harness.js';

let counter = 0;
const fresh = (what: string) => `team-writes-${what}-${(counter += 1)}`;

const runtime = recordTurnLevels(
  {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    deliverIntoTurn: async () => ({ status: 'delivered' }),
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', data: {} } as StreamEvent;
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime,
  () => 'acceptEdits'
);

/**
 * A running room turn in a new chat, in a chain `origin` started, that then read the web.
 *
 * @param origin - Who started the chain.
 * @param opts - What else the turn was sent with.
 * @param read - Whether the turn read the web.
 * @param firstTurn - Whether it is the chat's first, so all the chat ran is on record.
 * @returns The chat's id.
 */
export async function turn(
  origin: ChainOrigin,
  opts: MessageOpts = {},
  read = true,
  firstTurn = true
): Promise<string> {
  const chat = fresh('chat');
  const turnId = fresh('turn');
  noteRoomChainOrigin(turnId, origin);
  const events = runtime.sendMessage(chat, 'hi', {
    ...opts,
    roomTurn: { roomId: 'room-1', authorId: 'owner', turnId, firstTurn },
  } as unknown as MessageOpts);
  await events.next();
  if (read) {
    const web = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;
    markRunningTurnOutsider(chat, AGENT.agentPath, web);
  }
  return chat;
}

/**
 * Another message joins a chat's running turn.
 *
 * @param chat - The chat.
 */
export function steerInto(chat: string): void {
  void runtime.deliverIntoTurn!(chat, 'one more thing', { mode: 'steer' } as never);
}
