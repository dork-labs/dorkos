/**
 * A `/compact` handed over through the turn port (W9, DOR-5296), answered as
 * the chat's door always answered it. Its own module so the handler stays small.
 *
 * **What a person sees is unchanged.** When the chat is busy with the same
 * window's own turn, the intent waits for it, as it always did in that
 * window's turn chain: its run is held, rowless, for up to
 * {@link COMMAND_INTENT_QUEUE_WAIT_MS}, and runs once the turn ends. Busy with
 * anything else, it is refused at once (`endIfBusy`), as the lock refused it.
 *
 * **A wait that is not a busy chat** (a paused agent, an account that is out,
 * a full computer) is never sat out: its run is taken back at once and the
 * answer names that reason, never `session_locked` (W9 part 2).
 *
 * **DOR-1101.** A run that has not started by the bound is taken back before
 * the refusal is sent, so a person told it failed never has it run later. A
 * run whose launch already began cannot be taken back: it runs, and the answer
 * says it was accepted.
 *
 * @module routes/session-command-intent-handover
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { COMMAND_INTENT_QUEUE_WAIT_MS } from '@dorkos/shared/command-intents';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { WaitReason } from '@dorkos/shared/run-schemas';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { SessionTurns } from './session-chat-box.js';
import { sessionLockedBody } from './session-route-replies.js';

/** What the hand-over reads of the chat's runtime: who holds its lock. */
type LockReads = Pick<AgentRuntime, 'getLockInfo' | 'getInternalSessionId'>;

/**
 * Why a run held for its window's own turn is taken back at the bound. Never
 * `expired`: the person is told at once, so the chat shows no line later.
 */
const NOT_STARTED_IN_TIME = 'refused_busy';

/** Why a run whose wait has its own refusal is taken back. */
const REFUSED_AT_ONCE = 'refused';

/** What a /compact is told for each wait it is refused at once, rather than sat out. */
const OWN_REFUSALS: Partial<Record<WaitReason, Problem>> = {
  paused: problemBody('agent_paused', { detail: 'This chat’s agent is paused. Resume it first.' }),
  account_out: problemBody('conflict', { detail: 'This chat’s account is out of usage.' }),
  machine_full: problemBody('temporarily_unavailable', {
    detail: 'This computer is running all the chats it can. Try again soon.',
  }),
};

/** How a hand-over ended: the intent runs, or the refusal to answer. */
export type IntentAnswer = 'accepted' | { readonly refused: Problem };

/**
 * Whether the chat's lock is held by this window: the one case the intent
 * waits for, since it shared that window's turn chain.
 */
function ownWindowHolds(runtime: LockReads, sessionId: string, windowId?: string): boolean {
  if (windowId === undefined) return false;
  const held =
    runtime.getLockInfo(runtime.getInternalSessionId(sessionId) ?? sessionId) ??
    runtime.getLockInfo(sessionId);
  return held?.clientId === windowId;
}

/**
 * Wait until a run leaves `queued`, for at most `ms`.
 *
 * @returns Whether it began (any status but `queued` and `cancelled`); false at the bound.
 */
function beganWithin(port: ReturnType<SessionTurns['port']>, runId: string, ms: number) {
  return new Promise<boolean>((resolve) => {
    if (!port) return resolve(false);
    let settled = false;
    const stops: (() => void)[] = [];
    const settle = (began: boolean): void => {
      if (settled) return;
      settled = true;
      for (const stop of stops) stop();
      resolve(began);
    };
    const read = (status: string | undefined): void => {
      if (status !== undefined && status !== 'queued') settle(status !== 'cancelled');
    };
    const timer = setTimeout(() => settle(false), ms);
    stops.push(() => clearTimeout(timer));
    const unwatch = port.watch((run) => read(run.status), { runId });
    if (settled) unwatch();
    else stops.push(unwatch);
    read(port.get(runId)?.status);
  });
}

/**
 * Hand a checked command intent over through the turn port and say how it
 * went, or `undefined` when the run record is not wired yet.
 *
 * @param turns - The turn port.
 * @param start - The checked start, without `endIfBusy`: this decides it.
 * @param runtime - The chat's runtime, which names the lock's holder.
 * @param windowId - The sending window (`X-Client-Id`), when it named one.
 * @param waitMs - How long a run held for its window's own turn may wait.
 */
export async function handOverIntent(
  turns: SessionTurns,
  start: StartTurnInput,
  runtime: LockReads,
  windowId?: string,
  waitMs: number = COMMAND_INTENT_QUEUE_WAIT_MS
): Promise<IntentAnswer | undefined> {
  const { sessionId } = start;
  const waits = ownWindowHolds(runtime, sessionId, windowId);
  let answered: Promise<HandOverNowAnswer> | undefined;
  try {
    answered = turns.handOver(waits ? start : { ...start, endIfBusy: true });
  } catch (error) {
    if (error instanceof Error && error.name === 'TurnStartRefusedError') {
      return { refused: problemBody('invalid_request', { detail: error.message }) };
    }
    throw error;
  }
  if (!answered) return undefined;
  const answer = await answered;
  if (answer.kind === 'handed') return 'accepted';
  const ownRefusal =
    answer.kind === 'waiting' && answer.waitReason ? OWN_REFUSALS[answer.waitReason] : undefined;
  if (answer.kind === 'waiting' && ownRefusal) {
    // Taken back at once. A launch already under way, or no port to take it back, runs: 202.
    const port = turns.port();
    const taken = port !== undefined && port.withdraw(answer.runId, REFUSED_AT_ONCE);
    if (taken || port?.get(answer.runId)?.status === 'cancelled') return { refused: ownRefusal };
    return 'accepted';
  }
  if (answer.kind === 'refused' && answer.reason === 'agent_paused') {
    // Which agent, when the refusal names it, so the app can offer Resume (as for a message).
    const agentId = answer.refusal?.agentId;
    return {
      refused: problemBody('agent_paused', {
        detail: answer.refusal?.message ?? 'This chat’s agent is paused. Resume it first.',
        ...(agentId !== undefined ? { extensions: { agentId } } : {}),
      }),
    };
  }
  if (answer.kind === 'waiting') {
    const port = turns.port();
    if (waits && (await beganWithin(port, answer.runId, waitMs))) {
      return 'accepted';
    }
    // Taken back before the refusal goes out; a launch already under way runs.
    if (port?.withdraw(answer.runId, NOT_STARTED_IN_TIME) === false) {
      if (port.get(answer.runId)?.status !== 'cancelled') return 'accepted';
    }
  }
  if (answer.kind === 'waiting' || answer.reason === 'chat_busy') {
    const lockInfo = runtime.getLockInfo(sessionId);
    return { refused: sessionLockedBody(lockInfo?.clientId, lockInfo?.acquiredAt ?? Date.now()) };
  }
  return {
    refused: problemBody('conflict', {
      detail: answer.refusal?.message ?? 'The summary couldn’t start. Try again.',
    }),
  };
}
