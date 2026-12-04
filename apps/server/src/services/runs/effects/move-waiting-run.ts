/**
 * Moving a waiting run to another chat: the one move, shared by a room's
 * waiting run that follows its member's new seat (`RoomLine.moveToChat`) and
 * an agent's run that admission continues in a new chat when its chat's
 * account is out (DOR-5190, {@link continueRunInChat}), and one sent to a chat
 * whose work already went on elsewhere ({@link followRunToChat}).
 *
 * What is keyed by a run's chat, and how each moves in the move's one
 * transaction:
 *
 * - **The run's row and place**: `RunStore.moveToChat` gives it the next
 *   `chat_seq` in the new chat, and both chats' run lists are told.
 * - **Watchers keyed by chat**: after the move commits, the old chat's hear
 *   that the run left and the new chat's that it arrived
 *   (`SpaceTurnPort.changedChat`).
 * - **Its waiting start**: `EffectStore.moveStartToChat`.
 * - **The one live run a chat may hold**: not yet, since only a `queued` run
 *   moves, and a queued run is not live.
 * - **A tools binding**: none yet, since a binding links only to a run that
 *   started.
 *
 * A run that started never moves: it ends in its own chat, and anything that
 * carries it on is a new run.
 *
 * @module services/runs/effects/move-waiting-run
 */
import type { DbTransaction } from '@dorkos/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type { NamedAccount, AccountLeaveReason } from '@dorkos/shared/turn-account';
import type { RunStore, TurnRun } from '../run-store.js';
import type { EffectStore } from './effect-store.js';
import type { SpaceTurnPort } from '../turn-port.js';

/**
 * Move a waiting run and its waiting start to another chat, in one
 * transaction, when the run is still `queued` and `accepts` it.
 *
 * @param runs - The run record.
 * @param effects - The outbox.
 * @param runId - The run.
 * @param chatKey - The chat it moves to, as runs are kept.
 * @param accepts - What else the caller requires of the run.
 * @param port - Tells both chats' watchers once the move commits.
 * @returns The run as it was before the move, or `undefined` when it did not move.
 */
export function moveWaitingRun(
  runs: RunStore,
  effects: EffectStore,
  runId: string,
  chatKey: string,
  accepts: (run: TurnRun) => boolean,
  port?: Pick<SpaceTurnPort, 'changedChat'>
): TurnRun | undefined {
  return runs.transaction(() => {
    const run = runs.get(runId);
    if (run?.status !== 'queued' || run.startedAt !== null || !accepts(run)) return undefined;
    runs.moveToChat(run, chatKey);
    effects.moveStartToChat(runId, chatKey);
    port?.changedChat(runId, run.sessionId);
    return run;
  });
}

/** Verify the room's durable account move under the metadata writer's transaction. */
export function continuedRoomRunIsCurrent(
  tx: DbTransaction,
  runs: Pick<RunStore, 'get'> | undefined,
  request: Pick<TurnStartRequest, 'sessionId' | 'runId' | 'accountRef' | 'attempt'>
): boolean {
  const run = runs?.get(request.runId, tx);
  return (
    run?.origin?.kind === 'room' &&
    run.sessionId === request.sessionId &&
    run.attempt === request.attempt &&
    run.endedAt === null &&
    request.accountRef !== undefined &&
    run.accountRef === request.accountRef &&
    run.endingDetail.continuedFrom?.to.id === request.accountRef
  );
}

/** Where an agent's run goes on, and why: admission's `continue`. */
export interface ContinuedRun {
  /** The account the run leaves, and the one it goes on. */
  from: NamedAccount;
  to: NamedAccount;
  why: AccountLeaveReason;
}

/** What a move into a chat an automatic move made reads and writes. */
interface MoveIntoDeps {
  runs: RunStore;
  effects: EffectStore;
  port?: Pick<SpaceTurnPort, 'changedChat'>;
  takeSeed?: (sessionId: string, runId: string) => { seedContext: string } | undefined;
}

/**
 * Move an agent's waiting run into a chat an automatic move made, and the seed
 * that chat's link still holds into the run's start, inside the caller's
 * transaction. Only a run whose words are not a chat's queue row and whose
 * account is not decided yet moves.
 *
 * @returns The run as it was, with the seed its start now carries, or
 *   `undefined` when it did not move.
 */
function moveIntoMovedChat(
  deps: MoveIntoDeps,
  runId: string,
  chatKey: string
): { run: TurnRun; seedContext?: string } | undefined {
  const moved = moveWaitingRun(
    deps.runs,
    deps.effects,
    runId,
    chatKey,
    (run) => run.queueMessageId === null && run.accountRef === null,
    deps.port
  );
  if (!moved) return undefined;
  const taken = deps.takeSeed?.(chatKey, runId);
  const payload = deps.effects.openStartOf(runId)?.payload;
  if (!taken || payload === null || typeof payload !== 'object') return { run: moved };
  // A note the caller's own start carries (a room's re-run) follows the summary.
  const own = (payload as { seedContext?: unknown }).seedContext;
  const seedContext =
    typeof own === 'string' && own !== '' ? `${taken.seedContext}\n\n${own}` : taken.seedContext;
  deps.effects.rewriteStartOf(runId, { ...payload, seedContext });
  return { run: moved, seedContext };
}

/**
 * Carry an agent's waiting run on in the new chat the computer made for it
 * (DOR-5190, admission's `continue`), in one transaction: the run and its
 * start move there ({@link moveWaitingRun}), the seed the new chat's link holds
 * moves into the run's start, and the account the run goes on is written. The
 * run's own chat is then the saved next chat, so a restart starts it there and
 * never moves it again.
 *
 * Refused (nothing written) for a run that started, a run whose words wait in
 * a chat's queue, or a run that already has its account.
 *
 * @param deps.runs - The run record.
 * @param deps.effects - The outbox.
 * @param deps.port - Tells both chats' watchers.
 * @param deps.takeSeed - Takes the new chat's seed once (`ChatLinkStore.takeSeed`).
 * @param runId - The run.
 * @param chatKey - The new chat.
 * @param move - The accounts and why.
 * @returns The run as it was, with the seed its start now carries, or
 *   `undefined` when it did not move.
 */
export function continueRunInChat(
  deps: MoveIntoDeps,
  runId: string,
  chatKey: string,
  move: ContinuedRun
): { run: TurnRun; seedContext?: string } | undefined {
  return deps.runs.transaction(() => {
    const moved = moveIntoMovedChat(deps, runId, chatKey);
    if (!moved) return undefined;
    deps.runs.annotate(runId, {
      accountRef: move.to.id,
      endingDetail: {
        ...moved.run.endingDetail,
        continuedFrom: { chat: moved.run.sessionId, from: move.from, to: move.to, why: move.why },
      },
    });
    return moved;
  });
}

/**
 * Send an agent's waiting run on to the chat its chat's automatic moves led to
 * (DOR-5190, `followChat`), in one transaction: the run and its start move
 * there, a seed that chat's link still holds (its move has not started) goes
 * into the run's start, and the chat it was sent to is kept on the run
 * (`sentTo`). Its account is then decided there, as for any run.
 *
 * Refused (nothing written) as {@link continueRunInChat} is.
 *
 * @param deps - As {@link continueRunInChat} takes them.
 * @param runId - The run.
 * @param chatKey - The chat the moves led to.
 * @returns The run as it was, or `undefined` when it did not move.
 */
export function followRunToChat(
  deps: MoveIntoDeps,
  runId: string,
  chatKey: string
): TurnRun | undefined {
  return deps.runs.transaction(() => {
    const moved = moveIntoMovedChat(deps, runId, chatKey);
    if (!moved) return undefined;
    deps.runs.annotate(runId, {
      endingDetail: { ...moved.run.endingDetail, sentTo: moved.run.sessionId },
    });
    return moved.run;
  });
}
