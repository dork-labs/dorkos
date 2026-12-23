/**
 * The computer side's holder of each run's current rules object (spec
 * `computer-side-starts-alone` §5.2, gate note §6).
 *
 * The space side builds the object; this side keeps the latest one per chat
 * and hands it to the runtime that runs the turn. The object is deeply frozen
 * and unsigned on a Mac. A change is a new object with a higher version,
 * delivered to every `onChange` listener. Runtime code can only tighten it:
 * the one setter raises the outsider mark, and nothing here lowers a level,
 * clears a mark or adds an allow rule.
 *
 * @module services/session/turn-port/turn-rules/holder
 */
import { deepFreeze, type TurnRules } from '@dorkos/shared/turn-rules';

/** Called with the new object whenever a chat's rules change. */
export type TurnRulesListener = (rules: TurnRules) => void;

/** How many chats the holder remembers, oldest dropped first. */
const MEMORY = 10_000;

const current = new Map<string, TurnRules>();
const listeners = new Set<TurnRulesListener>();

function publish(rules: TurnRules): void {
  current.delete(rules.sessionId);
  current.set(rules.sessionId, rules);
  if (current.size > MEMORY) current.delete(current.keys().next().value!);
  for (const listener of listeners) listener(rules);
}

/**
 * Hold a new run's rules object for its chat, replacing the chat's last run's.
 *
 * @param rules - The object the space side built, already frozen.
 */
export function holdTurnRules(rules: TurnRules): void {
  publish(deepFreeze(rules));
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
 * Listen for changes to any chat's rules object.
 *
 * @param listener - Called with each new object.
 * @returns A function that stops listening.
 */
export function onTurnRulesChange(listener: TurnRulesListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Raise the outsider mark on a run: the only change runtime code may make. It
 * publishes a new object with a higher version, and does nothing when the run
 * is not the chat's current one or already carries the mark.
 *
 * @param sessionId - The chat the turn runs in.
 * @param runId - The run that read outside words.
 */
export function raiseOutsiderMark(sessionId: string, runId: string): void {
  const rules = current.get(sessionId);
  if (!rules || rules.runId !== runId || rules.marks.outsider) return;
  publish(
    deepFreeze({
      ...structuredClone(rules),
      version: rules.version + 1,
      marks: { ...structuredClone(rules.marks), outsider: true },
    })
  );
}

/**
 * Drop everything held. Test-only seam.
 *
 * @internal Exported for testing.
 */
export function resetTurnRules(): void {
  current.clear();
  listeners.clear();
}
