/**
 * The computer side's holder of each run's current rules object (spec
 * `computer-side-starts-alone` §5.2, gate note §6).
 *
 * The space side builds the object; this side keeps the latest one per chat
 * and hands it to the runtime that runs the turn. The object is deeply frozen
 * and unsigned on a Mac. Nothing here lowers a level, clears a mark or adds an
 * allow rule.
 *
 * @module services/session/turn-port/turn-rules/holder
 */
import { deepFreeze, type TurnRules } from '@dorkos/shared/turn-rules';

/** How many chats the holder remembers, oldest dropped first. */
const MEMORY = 10_000;

const current = new Map<string, TurnRules>();

/**
 * Hold a new run's rules object for its chat, replacing the chat's last run's.
 *
 * @param rules - The object the space side built, already frozen.
 */
export function holdTurnRules(rules: TurnRules): void {
  current.delete(rules.sessionId);
  current.set(rules.sessionId, deepFreeze(rules));
  if (current.size > MEMORY) current.delete(current.keys().next().value!);
}

/**
 * The rules object of a chat's current run, or `undefined` when none was
 * attached (a runtime driven outside the registration seam, as in a test).
 *
 * @param sessionId - The chat the turn runs in.
 */
export function turnRulesOf(sessionId: string): TurnRules | undefined {
  return current.get(sessionId);
}

/**
 * Drop everything held. Test-only seam.
 *
 * @internal Exported for testing.
 */
export function resetTurnRules(): void {
  current.clear();
}
