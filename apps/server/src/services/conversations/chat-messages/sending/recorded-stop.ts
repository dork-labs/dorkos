/**
 * Stop a chat's turn as the Stop button does: through the turn port, with the
 * stop written on its run (DOR-5015, W9), so every reader of the run (how it
 * ended, how its usage is counted) knows a stop was asked for.
 *
 * The turn port lives in another domain, so start-up hands its stop in
 * ({@link setChatStopper}, `stopChatTurn` in `services/runs`). It does so in
 * `wireCoreStores`, before the chat message service that stops chats exists
 * (`startSessionServices`), so a stop asked with none handed in fails closed:
 * no runtime is asked around the port.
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
 * Stop the chat's turn through the turn port start-up handed in.
 *
 * @param sessionId - The chat.
 * @param runtime - The chat's runtime, the port's fallback for a turn it did not start.
 * @returns The receipt.
 * @throws When start-up has not handed the stop in yet; no runtime is asked.
 */
export async function stopWithRecord(
  sessionId: string,
  runtime: Pick<AgentRuntime, 'interruptQuery'>
): Promise<InterruptReceipt> {
  if (!stopper) throw new Error('A chat stop was asked before start-up wired the turn port');
  return stopper(sessionId, runtime);
}
