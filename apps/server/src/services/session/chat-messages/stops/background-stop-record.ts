/**
 * A person's "Stop all background work" (DOR-3844), and the line it leaves in
 * the chat.
 *
 * The stop runs on the computer side (`ComputerTurnPort.stopBackgroundWork`).
 * What it did is saved here, in DorkOS's own chat-message store, as a `stop`
 * row with no sender chat: one writer and one reader for every runtime, so the
 * line survives a restart and a reopened chat on Claude Code, Codex, OpenCode
 * or Doe alike. Keyed by the request's id, so a retried request writes one row.
 *
 * Nothing is saved when nothing ran (`none`) or the runtime cannot say
 * (`unsupported`): there is nothing to show. The row names no account and no
 * sender: the person's own window drew the button.
 *
 * @module services/session/chat-messages/stops/background-stop-record
 */
import crypto from 'node:crypto';
import type { BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import type { ChatMessageRow } from '@dorkos/db';
import { logError, logger } from '../../../../lib/logger.js';
import type { ChatMessageStore } from '../chat-message-store.js';

/** What {@link recordBackgroundStop} needs. */
export interface BackgroundStopDeps {
  /** The chat-message store, when it is wired. */
  store: Pick<ChatMessageStore, 'insert' | 'get'> | undefined;
  /** This computer's face, asked to stop the chat's background work. */
  stopBackgroundWork: (chatId: string) => Promise<BackgroundStopAnswer>;
  /** The chat's canonical id, as the store keys its rows. */
  canonicalId: (chatId: string) => Promise<string>;
  /** Tell the chat's open windows its lines changed. */
  announce: (chatId: string) => void;
}

/**
 * Stop all of a chat's background work and save the line that says so.
 *
 * Never throws for the line: the stop happened, and only its line is lost.
 *
 * @param deps - What it needs.
 * @param chatId - The chat.
 * @param requestId - The request's id, so a retry writes one row.
 * @returns The computer face's answer.
 */
export async function recordBackgroundStop(
  deps: BackgroundStopDeps,
  chatId: string,
  requestId: string = crypto.randomUUID()
): Promise<BackgroundStopAnswer> {
  const answer = await deps.stopBackgroundWork(chatId);
  if (answer !== 'ended' && answer !== 'may-remain') return answer;
  const id = `background-stop-${requestId}`;
  try {
    const canonical = await deps.canonicalId(chatId).catch(() => chatId);
    if (deps.store && !deps.store.get(id)) {
      deps.store.insert(backgroundStopRow(id, canonical, answer));
      deps.announce(chatId);
    }
  } catch (err) {
    logger.warn('[chat.stop_background_work] could not save the line', {
      chat: chatId,
      ...logError(err),
    });
  }
  return answer;
}

/**
 * The row: no sender chat (`fromSessionId` is empty, so no chat's Sent list
 * ever reads it), the answer as its text, delivered at once.
 */
function backgroundStopRow(
  id: string,
  chatId: string,
  answer: 'ended' | 'may-remain'
): Parameters<ChatMessageStore['insert']>[0] {
  return {
    id,
    toSessionId: chatId,
    fromSessionId: '',
    fromAgentPath: '',
    fromAgentId: null,
    fromAgentName: '',
    fromChatTitle: null,
    kind: 'stop',
    text: answer,
    summary: null,
    nonce: null,
    delivery: 'interrupt',
    status: 'delivered',
    queueMessageId: null,
    ceilingJson: JSON.stringify('runtime-default'),
    replyToId: null,
  };
}

/**
 * A saved line as the chat's windows read it, beside the "Stopped by" lines.
 *
 * @param row - A `stop` row with no sender chat.
 */
export function backgroundStopNotice(row: ChatMessageRow): {
  id: string;
  background: 'ended' | 'may-remain';
  at: string;
} {
  return {
    id: row.id,
    background: row.text === 'ended' ? 'ended' : 'may-remain',
    at: row.createdAt,
  };
}
