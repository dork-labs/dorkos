/**
 * How this server wires each turn's rules object (spec `computer-side-starts-alone` §5.2): every
 * turn holds its run's object, built on the space side, or is refused (Security's C2); the object
 * is renewed while held, kept past the stream's end while the run's background work runs, and let
 * go when that work ends or the deadline after the run passes (C4); a chat a runtime renames
 * mid-turn keeps its runs' objects under the new id (C5).
 *
 * One function, so boot and the server's test setup wire it the same way.
 *
 * @module startup/runtimes/turn-rules-wiring
 */
import {
  setTurnRulesAttach,
  type TurnRulesAttach,
} from '../../services/core/runtime-seam/attach-turn-rules.js';
import { homeOf, resolveAgentHome } from '../../services/core/agent-identity/agent-home.js';
import {
  followRunningTurn,
  setLateMarkListener,
} from '../../services/core/turn-power/running-turn-marks.js';
import { marksNow } from '../../services/core/turn-power/turn-rules/held-marks.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../services/core/turn-power/turn-rules/builder.js';
import { setTurnRulesReader } from '../../services/runtimes/shared/policy/turn-chosen-mode.js';
import { setTurnMarkReads } from '../../services/runtimes/shared/policy/turn-marks-held.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { onDurableSessionRekey } from '../../services/session/turn-identity/durable-rekey.js';
import {
  aliasTurnRules,
  chatIsMarked,
  holdTurnRulesForRun,
  noteLateMark,
  onTurnRulesMarked,
  raiseTurnRules,
  turnRulesOf,
} from '../../services/session/turn-port/turn-rules/holder.js';

/**
 * Build one send's object, hold it, and follow the mark stores for it: a mark that lands while the
 * run, or its background work, holds the object is added to it (C23b part 3, ruling A). A home or a
 * store that cannot be read throws, so the send is refused (C2).
 *
 * @param request - The send, as the registration seam hands it.
 */
export const holdFollowedTurn: TurnRulesAttach = (request) => {
  const { sessionId, runId, cwd, forAgent } = request;
  const home = homeOf(resolveAgentHome(cwd, forAgent));
  const hold = holdTurnRulesForRun(
    buildTurnRules({ ...request, ...(home !== undefined ? { home } : {}) }),
    TURN_RULES_LEASE_MS
  );
  followRunningTurn(sessionId, primaryOf(sessionId), (ids, landed) =>
    raiseTurnRules(sessionId, runId, marksNow(ids, home, landed))
  );
  return hold;
};

let stopAliasing: (() => void) | undefined;

/**
 * Wire the rules object: the seam's build-and-hold, the runtimes' reader, and the rename carry.
 * Calling it again wires the same things once.
 */
export function wireTurnRules(): void {
  setTurnRulesAttach(holdFollowedTurn);
  setTurnRulesReader(turnRulesOf);
  setTurnMarkReads({ watch: onTurnRulesMarked, chatMarked: chatIsMarked });
  setLateMarkListener(noteLateMark);
  stopAliasing?.();
  stopAliasing = onDurableSessionRekey(aliasTurnRules);
}
