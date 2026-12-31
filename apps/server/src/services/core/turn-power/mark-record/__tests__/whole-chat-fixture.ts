/**
 * One agent's chats for the saved record's tests: real turns and reads through the real mark path,
 * and what a restart leaves of them.
 */
import type { Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import { noteOwnersCleanSend } from '../../held-chat-mark.js';
import { endReadMark, noteReadMark, resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetRunningTurnMarks } from '../../running-turn-marks.js';
import { recordTurnLevels } from '../../turn-levels.js';
import { setEverOutsideDb } from '../ever-outside.js';
import type { ReadMarkSource } from '../mark-source.js';

/** The agent every chat here belongs to. */
export const WREN = '/agents/wren';

/** A web page nobody trusts. */
export const PAGE: ReadMarkSource = {
  kind: 'web',
  tool: 'WebFetch',
  host: 'example.com',
  soleHost: true,
};

/** Run one real turn of a chat, clean unless told otherwise. */
export async function turn(chat: string, opts: MessageOpts = {}): Promise<void> {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: WREN, ...opts })) {
    // drain
  }
}

/** Run a turn the owner's own message starts, vouched for as the dispatcher does. */
export async function ownersTurn(chat: string): Promise<void> {
  const messageId = `owner-${chat}`;
  noteOwnersCleanSend(messageId, chat);
  await turn(chat, { messageId });
}

/** A chat reads something in one turn, and the next real turn ends that turn's mark. */
export async function readThenCleanTurn(chat: string, source: ReadMarkSource): Promise<void> {
  await turn(chat);
  noteReadMark(chat, WREN, source);
  endReadMark(chat);
  await turn(chat);
}

/** Leave what a restart leaves: the rows, and nothing in this process's memory. */
export function restart(db: Db): void {
  resetLiveOutsiderTurns();
  resetRunningTurnMarks();
  resetSessionKeys();
  setEverOutsideDb(db);
}
