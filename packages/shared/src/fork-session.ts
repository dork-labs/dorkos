/**
 * How a runtime copies a chat. Part of the `AgentRuntime` contract (`agent-runtime.ts`).
 *
 * @module shared/fork-session
 */

/** How `AgentRuntime.forkSession` copies a chat. */
export interface ForkSessionOpts {
  /** Copy the conversation up to this message; absent, all of it. */
  upToMessageId?: string;
  /** The copy's title. */
  title?: string;
  /**
   * Called once with the copy's id, as soon as the copy exists and before anything else is done
   * with it. When it throws, the runtime deletes the copy and the fork fails.
   */
  onCopied?: (copyId: string) => void;
}
