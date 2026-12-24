/**
 * The computer side's holder of each run's current rules object (spec
 * `computer-side-starts-alone` §5.2, gate note §6).
 *
 * The space side builds the object; this side keeps the latest one per chat
 * and hands it to the runtime that runs the turn. The object is deeply frozen
 * and unsigned on a Mac. A renewal is a new object whose `notAfter` moved and
 * whose `version` did not: `version` rises only when the content (mode,
 * marks or bound) changes, and nothing here changes content. Nothing here
 * lowers a level, clears a mark or adds an allow rule.
 *
 * `paused` can only hold (spec C17, condition 7): it is read from this
 * computer's pause set, which only the space fills, each time the object is
 * handed out. An object the space built with `paused` keeps it; one whose agent
 * the set holds paused reads `paused: true` whatever it was built with, and no
 * renewal or replacement can clear it while the pause is in force.
 *
 * @module services/session/turn-port/turn-rules/holder
 */
import { deepFreeze, type TurnRules } from '@dorkos/shared/turn-rules';
import { isHomePausedHere } from '../pause/pause-set.js';

/** How many chats the holder remembers, oldest dropped first. */
const MEMORY = 10_000;

const current = new Map<string, TurnRules>();

function publish(rules: TurnRules): void {
  current.delete(rules.sessionId);
  current.set(rules.sessionId, rules);
  if (current.size > MEMORY) current.delete(current.keys().next().value!);
}

/**
 * Hold a new run's rules object for its chat, replacing the chat's last run's.
 *
 * @param rules - The object the space side built, already frozen.
 */
function holdTurnRules(rules: TurnRules): void {
  publish(deepFreeze(rules));
}

/**
 * The rules object of a chat's current run, or `undefined` when none was
 * attached (a runtime driven outside the registration seam, as in a test),
 * the held one is for another chat, or it is past its `notAfter`. A stale
 * object is dropped, so the runtime falls back to its old reader.
 *
 * @param sessionId - The chat the turn runs in.
 * @param now - The time to check `notAfter` against, as epoch milliseconds.
 */
export function turnRulesOf(sessionId: string, now: number = Date.now()): TurnRules | undefined {
  const rules = current.get(sessionId);
  if (!rules || rules.sessionId !== sessionId) return undefined;
  if (now >= rules.notAfter) {
    current.delete(sessionId);
    return undefined;
  }
  if (rules.paused === true || !isHomePausedHere(rules.agentId)) return rules;
  return deepFreeze({ ...structuredClone(rules), paused: true });
}

/**
 * Let go of a run's rules object when the run ends. A newer run in the same
 * chat keeps its own object: only the named run's is cleared.
 *
 * @param sessionId - The chat the run ran in.
 * @param runId - The run that ended; absent for a send with no run record.
 */
function releaseTurnRules(sessionId: string, runId: string | undefined): void {
  if (current.get(sessionId)?.runId === runId) current.delete(sessionId);
}

/**
 * Keep a live run's object good: every `leaseMs / 5` its `notAfter` moves to
 * `leaseMs` from now, as a new object with the same `version` (only content
 * changes raise it; a renewal changes none). It renews only
 * the named run's object while it is still good, so a lapsed or replaced one
 * stays lapsed or replaced. Call the returned function when the run ends.
 *
 * @param sessionId - The chat the run runs in.
 * @param runId - The run record the object binds to.
 * @param leaseMs - How long one renewal keeps the object good.
 * @returns A function that stops renewing.
 */
function renewTurnRulesWhileLive(sessionId: string, runId: string, leaseMs: number): () => void {
  const timer = setInterval(
    () => {
      const rules = current.get(sessionId);
      const now = Date.now();
      if (!rules || rules.runId !== runId || now >= rules.notAfter) {
        clearInterval(timer);
        return;
      }
      publish(
        deepFreeze({
          ...structuredClone(rules),
          notAfter: now + leaseMs,
        })
      );
    },
    Math.max(1, Math.floor(leaseMs / 5))
  );
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Hold a send's object for as long as its run lives: renewed while the run is
 * live when it names a run record, and let go by the function this returns,
 * which the send calls once the run's stream ends.
 *
 * @param rules - The object the space side built for the send.
 * @param leaseMs - How long one renewal keeps the object good.
 * @returns A function that stops renewing and lets go of the object.
 */
export function holdTurnRulesForRun(rules: TurnRules, leaseMs: number): () => void {
  holdTurnRules(rules);
  const { sessionId, runId } = rules;
  const stopRenewing =
    runId === undefined ? undefined : renewTurnRulesWhileLive(sessionId, runId, leaseMs);
  return () => {
    stopRenewing?.();
    releaseTurnRules(sessionId, runId);
  };
}

/**
 * Drop everything held. Test-only seam.
 *
 * @internal Exported for testing.
 */
export function resetTurnRules(): void {
  current.clear();
}
