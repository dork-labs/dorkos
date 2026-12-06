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
 * When DorkOS itself ends the work (the four-hour ceiling, a slot reclaim, a
 * pause, a credits unlink), {@link backgroundEndingWriter} saves the same kind
 * of row with why and how many jobs in its `summary`, keyed by the chat and
 * the ending, so a restart never writes it twice.
 *
 * @module services/conversations/chat-messages/stops/background-stop-record
 */
import crypto from 'node:crypto';
import type { BackgroundEnding, BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import {
  BackgroundEndReasonSchema,
  type BackgroundEndReason,
} from '@dorkos/shared/additional-context';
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

/** What {@link backgroundEndingWriter} needs. */
export type BackgroundEndingDeps = Omit<BackgroundStopDeps, 'store' | 'stopBackgroundWork'> & {
  store: Pick<ChatMessageStore, 'insert' | 'get' | 'update' | 'delete'> | undefined;
};

/**
 * The line writer startup hands to `backgroundEndingReport`: one row per chat and
 * ending, the reason and job count in its `summary`. Saved `pending` before the
 * work is closed and settled once the outcome is known; a row still pending at
 * boot is settled `may-remain` (`ChatMessageStore.settlePendingBackgroundStops`).
 * A pending row reads as `may-remain` meanwhile.
 *
 * @param deps - The store, the canonical id, and the windows to tell.
 */
export function backgroundEndingWriter(deps: BackgroundEndingDeps) {
  return async (ending: BackgroundEnding): Promise<void> => {
    if (!deps.store) return;
    const canonical = await deps.canonicalId(ending.sessionId).catch(() => ending.sessionId);
    const id = `background-end-${canonical}-${ending.reason}-${ending.at}`;
    const row = deps.store.get(id);
    const summary = JSON.stringify({ ending: ending.reason, jobs: ending.jobs });
    if (ending.jobs <= 0) {
      // Everything had just ended on its own: DorkOS ended nothing, so no line.
      if (row?.text !== 'pending') return;
      deps.store.delete(id);
    } else if (!row) {
      deps.store.insert({ ...backgroundStopRow(id, canonical, ending.outcome), summary });
    } else if (row.text === 'pending' && ending.outcome !== 'pending') {
      deps.store.update(id, { text: ending.outcome, summary });
    } else {
      return; // Already saved, or already settled: written once.
    }
    deps.announce(ending.sessionId);
  };
}

/**
 * The row: no sender chat (`fromSessionId` is empty, so no chat's Sent list
 * ever reads it), the answer as its text, delivered at once.
 */
function backgroundStopRow(
  id: string,
  chatId: string,
  answer: 'pending' | 'ended' | 'may-remain'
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
  ending?: BackgroundEndReason;
  jobs?: number;
  at: string;
} {
  return {
    id: row.id,
    background: row.text === 'ended' ? 'ended' : 'may-remain',
    ...endingOf(row.summary),
    at: row.createdAt,
  };
}

/** Why DorkOS ended it and how many jobs, from a row's `summary`; nothing for a person's stop. */
function endingOf(summary: string | null): { ending?: BackgroundEndReason; jobs?: number } {
  if (!summary) return {};
  try {
    const parsed = JSON.parse(summary) as { ending?: unknown; jobs?: unknown };
    const ending = BackgroundEndReasonSchema.safeParse(parsed.ending);
    if (!ending.success) return {};
    const jobs = typeof parsed.jobs === 'number' && parsed.jobs > 0 ? parsed.jobs : undefined;
    return { ending: ending.data, ...(jobs !== undefined ? { jobs } : {}) };
  } catch {
    return {};
  }
}
