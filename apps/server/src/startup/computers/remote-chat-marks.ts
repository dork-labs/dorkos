/**
 * What the turns a chat runs on another computer leave on the chat's own row
 * (spec `space-computer-contract` §6.5; step W17), as the turn seam leaves it
 * for a turn that runs here (`chat-turn-record.ts`): whether one read words
 * DorkOS cannot vouch for, the teammates its chain ran for, and the limit of the
 * API key that started it.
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
import { chatKeyLimit } from '../../services/core/turn-power/chat-row/chat-key-limit.js';
import {
  TEAMMATES_UNREADABLE,
  noteChatTeammates,
  raiseChatRow,
  replaceKeyLimit,
  storedTeammatesOf,
} from '../../services/core/turn-power/chat-row/chat-turn-record.js';
import { lastTurnHeld, noteTurnHold } from '../../services/core/turn-power/continuation-hold.js';
import { noteTrustedRead } from '../../services/core/turn-power/live-outsider-turns.js';
import { hasMarks, type TurnMarks } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import {
  runBoundsOf,
  runMarksOf,
  unionMarks,
  type StoredMarks,
} from '../../services/runs/remote-runs/run-bounds.js';
import { lastRunMarked, MarkNotKeptError } from '../../services/runs/turn-levels/run-marks.js';
import { isRemoteRunOwner } from '../../services/runs/wire-receipts/remote-owner.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { isCleanStart } from './remote-clean-start.js';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { joinCeilings, keyLimitOf, storedLimitOf } from '@dorkos/shared/merged-holds';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';

/**
 * The marks a chat's row keeps now, and the outside mark of its last runs: that is where one the
 * row could not keep is (`markLastRun`), and any other is on both.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function chatMarksKept(sessionId: string): StoredMarks {
  const teammate = storedTeammatesOf(sessionId);
  if (teammate === TEAMMATES_UNREADABLE) return { outsider: true };
  const store = getRunRecord()?.store;
  const outside = lastTurnHeld(sessionId) || (store && lastRunMarked(store, sessionId));
  return {
    ...(outside ? { outsider: true as const } : {}),
    ...(teammate !== undefined ? { teammate } : {}),
  };
}

/** The clean turn about to end what each chat keeps, until its report is written down. */
const ending = new Map<string, string>();

/**
 * Add marks to a chat's row, and the limit of the key that starts a turn there. The marks outlast
 * a clean turn whose end of them has not run yet; the limit, until another turn there starts.
 *
 * @param sessionId - The chat.
 * @param marks - The marks one of its turns carries.
 * @param ceiling - The ceiling a turn about to be sent starts with.
 * @throws {MarkNotKeptError} When the row could not be written.
 */
export function keepChatMarks(
  sessionId: string,
  marks: TurnMarks,
  ceiling?: TurnPermissionCeiling
): void {
  if (hasMarks(marks)) ending.delete(primaryOf(sessionId));
  const own = keyLimitOf(storedLimitOf(ceiling));
  // A mark rewrites the row's limit, so what the chat already has goes back beside it.
  const rewrites = own !== undefined || marks.outsider === true;
  const limit = rewrites ? joinCeilings(chatKeyLimit(sessionId), own) : undefined;
  if (!raiseChatRow(sessionId, marks, limit)) throw new MarkNotKeptError();
}

/**
 * Remember that a chat read outside words in a turn that may be over, so what it sends another
 * chat later is held even after a clean turn ended its marks. The running turn is not marked by it.
 *
 * @param sessionId - The chat.
 */
export function noteReadElsewhere(sessionId: string): void {
  noteTrustedRead(primaryOf(sessionId), { kind: 'unknown' });
}

/**
 * Give a chat the key limit of a turn that started there, in place of an earlier turn's. Read once
 * the report that said so is written down, as {@link endChatMarks} is. The limit of a turn sent and
 * not ended yet stays beside it. A run whose bounds cannot be read changes nothing.
 *
 * @param runId - The run that started.
 * @param sessionId - Its chat.
 */
export function takeKeyLimitOf(runId: string, sessionId: string): void {
  queueMicrotask(() => {
    const store = getRunRecord()?.store;
    const run = store?.get(runId);
    if (!store || !run || run.startedAt === null) return;
    let limit: TurnPermissionCeiling | undefined;
    for (const { id, endedAt } of store.listForChat(run.sessionId)) {
      if (id !== runId && endedAt !== null) continue;
      const kept = runBoundsOf(store.frozen, id);
      if (kept === undefined && id === runId) return;
      limit = joinCeilings(limit, keyLimitOf(storedLimitOf(kept?.bounds.permissionCeiling)));
    }
    // A limit is written even when it reads the same here: ending the marks clears it from the row.
    if (limit === undefined && chatKeyLimit(sessionId) === undefined) return;
    replaceKeyLimit(sessionId, limit);
  });
}

/**
 * A remote run's inputs with every mark its own row keeps, whatever starts it: one sent again
 * carries what landed on it the last time. And the outsider mark its chat keeps, for a start that
 * is not clean, as a start here takes it (`held-chat-mark.ts`): one that carries
 * the chat on, a schedule's, another chat's message. A room's new turn works out its
 * own marks from the posts it answers, and a teammate's limit is a bound the
 * start already names (`ceilingForCarryOn`).
 *
 * @param request - The start, as the home was asked for it.
 * @param inputs - What its rules are built from.
 */
export function withChatMark(request: TurnStartRequest, inputs: RemoteRunInputs): RemoteRunInputs {
  const store = getRunRecord()?.store;
  const row = store && runMarksOf(store.frozen, request.runId);
  const own = row && hasMarks(row) ? withMarks(inputs, row) : inputs;
  if (request.origin.kind === 'room' && !request.continues) return own;
  if (isCleanStart(request)) return own;
  if (chatMarksKept(request.sessionId).outsider !== true) return own;
  return withMarks(own, { outsider: true });
}

/** A run's inputs with more marks. */
function withMarks(inputs: RemoteRunInputs, marks: StoredMarks): RemoteRunInputs {
  return { ...inputs, marks: unionMarks(inputs.marks ?? {}, marks) };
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
