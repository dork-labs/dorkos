/**
 * The port a runtime's own gate asks before it shows a card for `session_start`: the level the new
 * chat will run at, when an API key's limit sets it. Boot wires the answer, which is the one
 * DorkOS's own approval card names (`core/operator/agent-tools/start-spin-off-capability.ts`).
 * Unwired, or when the answer cannot be worked out, the card shows what was asked.
 *
 * @module services/runtimes/start-card
 */
import type { InSessionContext } from '@dorkos/shared/agent-facts';

/** What the tool itself will be told of the call: its agent, its chat and the chat's live facts. */
export interface StartCardCaller extends InSessionContext {
  /** The calling chat. */
  readonly sessionId?: string;
  /** What the chat is set to, and the mode its turn really runs at. */
  readonly sessionTurnFacts: Readonly<{
    chosenFull: boolean;
    ceilinged: boolean;
    runtime: string;
    runningMode?: string;
    neverAsks: boolean;
  }>;
}

/** The mode a start will run at, or `undefined` when the card shows what was asked. */
export type StartCardLevel = (
  input: unknown,
  caller: StartCardCaller
) => Promise<string | undefined>;

let level: StartCardLevel | undefined;

/**
 * Wire the answer. Called once at boot; `undefined` drops it, and every card shows what was asked.
 *
 * @param next - The space side's answer.
 */
export function setStartCardLevel(next: StartCardLevel | undefined): void {
  level = next;
}

/**
 * The mode a start's card names in place of the one asked for. Only the card's wording rides on
 * it: the start works out and holds its own level.
 *
 * @param input - The tool's input, as the model sent it.
 * @param caller - The calling chat, from the live session and never from the input.
 */
export async function startCardLevel(
  input: unknown,
  caller: StartCardCaller
): Promise<string | undefined> {
  try {
    return await level?.(input, caller);
  } catch {
    return undefined;
  }
}
