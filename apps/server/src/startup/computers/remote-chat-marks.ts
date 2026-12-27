/**
 * What the turns a chat runs on another computer leave on the chat's own row
 * (spec `space-computer-contract` §6.5; step W17), as the turn seam leaves it
 * for a turn that runs here (`chat-turn-record.ts`): whether one read words
 * DorkOS cannot vouch for, and the teammates its chain ran for.
 *
 * Kept from what the home itself sends and is told, so every later start in the
 * chat reads it, here or there, and after a restart of the home. Marks are only
 * added, until a clean turn (`isCleanStart`) starts with none of its own. Marks
 * that cannot be read count as the outsider mark, and marks that cannot be
 * written fail what brought them, so they are sent again.
 *
 * @module startup/computers/remote-chat-marks
 */
import type { RemoteRunInputs } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  TEAMMATES_UNREADABLE,
  noteChatTeammates,
  raiseChatRow,
  storedTeammatesOf,
} from '../../services/core/turn-power/chat-row/chat-turn-record.js';
import { lastTurnHeld, noteTurnHold } from '../../services/core/turn-power/continuation-hold.js';
import { hasMarks, type TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import { runMarksOf, type StoredMarks } from '../../services/runs/remote-runs/run-bounds.js';
import { MarkNotKeptError } from '../../services/runs/turn-levels/run-marks.js';
import { isRemoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { isCleanStart } from './remote-clean-start.js';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';

/**
 * The marks a chat's row keeps now.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatMarksKept(sessionId: string): StoredMarks {
  const teammate = storedTeammatesOf(sessionId);
  if (teammate === TEAMMATES_UNREADABLE) return { outsider: true };
  return {
    ...(lastTurnHeld(sessionId) ? { outsider: true as const } : {}),
    ...(teammate !== undefined ? { teammate } : {}),
  };
}

/** The clean turn about to end what each chat keeps, until its report is written down. */
const ending = new Map<string, string>();

/**
 * Add marks to a chat's row. They outlast a clean turn whose end of them has not run yet.
 *
 * @param sessionId - The chat.
 * @param marks - The marks one of its turns carries.
 * @throws {MarkNotKeptError} When the row could not be written.
 */
export function keepChatMarks(sessionId: string, marks: TurnMarks): void {
  if (hasMarks(marks)) ending.delete(primaryOf(sessionId));
  if (!raiseChatRow(sessionId, marks)) throw new MarkNotKeptError();
}

/**
 * A remote run's inputs with the outsider mark its chat keeps, for a start that
 * is not clean, as a start here takes it (`held-chat-mark.ts`): one that carries
 * the chat on, a schedule's, another chat's message. A room's new turn works out its
 * own marks from the posts it answers, and a teammate's limit is a bound the
 * start already names (`ceilingForCarryOn`).
 *
 * @param request - The start, as the home was asked for it.
 * @param inputs - What its rules are built from.
 */
export function withChatMark(request: TurnStartRequest, inputs: RemoteRunInputs): RemoteRunInputs {
  if (request.origin.kind === 'room' && !request.continues) return inputs;
  if (isCleanStart(request)) return inputs;
  if (chatMarksKept(request.sessionId).outsider !== true) return inputs;
  return { ...inputs, marks: { ...inputs.marks, outsider: true } };
}

/**
 * Keep a run's marks on its chat, once they rose or its runtime opened it. A
 * run of this computer's own is left to the turn seam.
 *
 * @param runId - The run.
 */
export function keepRunMarksOnChat(runId: string): void {
  const store = getRunRecord()?.store;
  const run = store?.get(runId);
  if (!store || !run || !isRemoteRunOwner(run.ownerEpoch)) return;
  keepChatMarks(run.sessionId, runMarksOf(store.frozen, runId) ?? { outsider: true });
}

/**
 * End what a chat's row keeps, as a clean turn of its started. Read again once
 * the report that said so is written down: a start undone with it, or a mark
 * that came by then, ends nothing.
 *
 * @param runId - The clean turn's run.
 * @param sessionId - Its chat.
 */
export function endChatMarks(runId: string, sessionId: string): void {
  const chat = primaryOf(sessionId);
  ending.set(chat, runId);
  queueMicrotask(() => {
    if (ending.get(chat) !== runId) return;
    ending.delete(chat);
    const store = getRunRecord()?.store;
    const run = store?.get(runId);
    if (!store || !run || run.startedAt === null) return;
    if (hasMarks(runMarksOf(store.frozen, runId) ?? { outsider: true })) return;
    noteTurnHold(run.sessionId, false);
    noteChatTeammates(run.sessionId, undefined);
  });
}
