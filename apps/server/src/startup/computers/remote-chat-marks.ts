/**
 * What the turns a chat runs on another computer leave on the chat's own row
 * (spec `space-computer-contract` §6.5; step W17), as the turn seam leaves it
 * for a turn that runs here (`chat-turn-record.ts`): whether one read words
 * DorkOS cannot vouch for, and the teammates its chain ran for.
 *
 * Kept from what the home itself sends and is told, so every later start in the
 * chat reads it, here or there, and after a restart of the home. Marks are only
 * added, until a clean turn (`isCleanStart`) starts with none of its own. Marks
 * that cannot be read count as the outsider mark.
 *
 * @module startup/computers/remote-chat-marks
 */
import type { RemoteRunInputs } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  TEAMMATES_UNREADABLE,
  noteChatTeammates,
  storedTeammatesOf,
} from '../../services/core/turn-power/chat-row/chat-turn-record.js';
import { lastTurnHeld, noteTurnHold } from '../../services/core/turn-power/continuation-hold.js';
import { hasMarks, mergeMarks, type TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import {
  runMarksOf,
  unionMarks,
  type StoredMarks,
} from '../../services/runs/remote-runs/run-bounds.js';
import { isRemoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';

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

/**
 * Add marks to a chat's row.
 *
 * @param sessionId - The chat.
 * @param marks - The marks one of its turns carries.
 */
export function keepChatMarks(sessionId: string, marks: TurnMarks): void {
  if (marks.outsider === true) noteTurnHold(sessionId, true);
  if (marks.teammate === undefined) return;
  const kept = storedTeammatesOf(sessionId);
  // A row that cannot be read stays as it is: it already holds every later start.
  if (kept === TEAMMATES_UNREADABLE) return;
  noteChatTeammates(sessionId, unionMarks({ teammate: kept }, marks as StoredMarks).teammate);
}

/**
 * A remote run's inputs with the marks its chat keeps joined to its start's
 * own: for every start but a clean one.
 *
 * @param inputs - What its rules are built from.
 */
export function withChatMarks(inputs: RemoteRunInputs): RemoteRunInputs {
  const marks = mergeMarks(inputs.marks ?? {}, chatMarksKept(inputs.sessionId));
  return hasMarks(marks) ? { ...inputs, marks } : inputs;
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
 * the report that said so is written down: a start undone with it, or one
 * marked by then, ends nothing.
 *
 * @param runId - The clean turn's run.
 */
export function endChatMarks(runId: string): void {
  queueMicrotask(() => {
    const store = getRunRecord()?.store;
    const run = store?.get(runId);
    if (!store || !run || run.startedAt === null) return;
    if (hasMarks(runMarksOf(store.frozen, runId) ?? { outsider: true })) return;
    noteTurnHold(run.sessionId, false);
    noteChatTeammates(run.sessionId, undefined);
  });
}
