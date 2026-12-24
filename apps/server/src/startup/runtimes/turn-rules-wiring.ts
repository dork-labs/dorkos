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
import { setTurnRulesAttach } from '../../services/core/runtime-seam/attach-turn-rules.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../services/core/turn-power/turn-rules/builder.js';
import { setTurnRulesReader } from '../../services/runtimes/shared/policy/turn-chosen-mode.js';
import { onDurableSessionRekey } from '../../services/session/turn-identity/durable-rekey.js';
import {
  aliasTurnRules,
  holdTurnRulesForRun,
  turnRulesOf,
} from '../../services/session/turn-port/turn-rules/holder.js';

let stopAliasing: (() => void) | undefined;

/**
 * Wire the rules object: the seam's build-and-hold, the runtimes' reader, and the rename carry.
 * Calling it again wires the same things once.
 */
export function wireTurnRules(): void {
  setTurnRulesAttach((request) =>
    holdTurnRulesForRun(buildTurnRules(request), TURN_RULES_LEASE_MS)
  );
  setTurnRulesReader(turnRulesOf);
  stopAliasing?.();
  stopAliasing = onDurableSessionRekey(aliasTurnRules);
}
