/**
 * Stop a chat's turn as the Stop button does: through the turn port, with the
 * stop written on its run (DOR-5015, W9), so every reader of the run (how it
 * ended, how its usage is counted) knows a stop was asked for.
 *
 * The turn port lives in another domain, so start-up hands its stop in
 * ({@link setChatStopper}, `stopChatTurn` in `services/runs`); until then the
 * runtime is asked directly, with nothing written.
 *
 * @module services/conversations/chat-messages/sending/recorded-stop
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/types';

/** Stops a chat's turn through the turn port, the runtime being the fallback. */
export type ChatStopper = (
  sessionId: string,
  runtime: Pick<AgentRuntime, 'interruptQuery'>
) => Promise<InterruptReceipt>;

let stopper: ChatStopper | undefined;

/**
 * Hand in the turn port's chat stop (start-up, `turn-usage-wiring.ts`).
 *
 * @param next - The stop, or `undefined` to forget it.
 */
export function setChatStopper(next: ChatStopper | undefined): void {
  stopper = next;
}

/**
 * Stop the chat's turn through the turn port once start-up handed it in.
 *
 * @param sessionId - The chat.
 * @param runtime - The chat's runtime.
 * @returns The receipt.
 */
export function stopWithRecord(
  sessionId: string,
  runtime: Pick<AgentRuntime, 'interruptQuery'>
): Promise<InterruptReceipt> {
  return stopper ? stopper(sessionId, runtime) : runtime.interruptQuery(sessionId);
}
