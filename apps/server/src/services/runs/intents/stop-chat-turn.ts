/**
 * The space face's stop for a chat's live turn, whoever started it (spec
 * `space-computer-contract` W9; `turns-survive-restarts` §3.6 item 3). Kept
 * beside `turn-port.ts`, which may not grow.
 *
 * The request is written on the chat's live run before anything is asked, and
 * the receipt after, as every stop does (§4.4), under the caller's own `via`
 * (a pause records `pause`). A run the port started is stopped through the
 * computer face, which asks only that run's turn. A turn the port did not
 * start (one its runtime opened by itself, or a compaction) has nothing there
 * to stop, so the caller's runtime interrupt is asked instead, exactly as the
 * caller asked it before. A run another computer owns is stopped through
 * that computer's face (`turn.stop`, W16, `remote-run-face.ts`).
 *
 * @module services/runs/intents/stop-chat-turn
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import { getRunRecord, recordStopReceipt, recordStopRequest } from '../index.js';
import type { RunStopRequest } from '../run-store.js';
import { stopRemoteRun } from '../remote-runs/remote-run-face.js';

/** The runtime a turn the port did not start is stopped at, or that stop already bound to its chat. */
export type ChatTurnFallback<R extends { outcome: string } = InterruptReceipt> =
  Pick<AgentRuntime, 'interruptQuery'> | (() => Promise<R>);

/** Who asked a stop, and through what. */
export type ChatStopAsk = Pick<RunStopRequest, 'by' | 'via'> & {
  /**
   * Write the stop only on a turn under way (`started` or `running`): a chat
   * message's stop must not cancel a run still starting, which the Stop
   * button's own path handles with its queue (DOR-5566).
   */
  underWayOnly?: true;
};

/** Whether the chat's live run has a turn under way. */
function turnUnderWay(sessionId: string): boolean {
  const live = getRunRecord()?.store.liveRunOf(sessionId);
  return live?.status === 'started' || live?.status === 'running';
}

/**
 * Stop a chat's live turn through the turn port, falling back to the runtime
 * for a turn the port did not start. A throw from the interrupt is recorded as
 * a `failed` receipt and passed on.
 *
 * @param sessionId - The chat.
 * @param ask - Who asked, and the `via` the run records.
 * @param fallback - The chat's runtime, or its interrupt, for a turn the port did not start.
 * @returns The receipt.
 */
export async function stopChatTurn<R extends { outcome: string } = InterruptReceipt>(
  sessionId: string,
  ask: ChatStopAsk,
  fallback: ChatTurnFallback<R>
): Promise<InterruptReceipt | R> {
  const interrupt: () => Promise<InterruptReceipt | R> =
    typeof fallback === 'function' ? fallback : () => fallback.interruptQuery(sessionId);
  const { underWayOnly, ...asked } = ask;
  const request =
    underWayOnly && !turnUnderWay(sessionId) ? undefined : recordStopRequest(sessionId, asked);
  try {
    const record = getRunRecord();
    // A run another computer owns is stopped there, never at this Mac (W16).
    const remote = request && record ? await stopRemoteRun(record.store, request.runId) : undefined;
    const viaPort = remote ?? (request ? await record?.computer()?.stop(request.runId) : undefined);
    const receipt = viaPort ?? (await interrupt());
    recordStopReceipt(request, receipt);
    return receipt;
  } catch (err) {
    recordStopReceipt(request, { outcome: 'failed' });
    throw err;
  }
}
