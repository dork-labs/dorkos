/**
 * The `place` caller bar (`http.callerBar: 'place'`): is this request at the computer DorkOS runs
 * on? It asks `isAtThisComputer` and nothing else, as the hand routes it stands in for did, so a
 * person, an agent and a program at this computer all pass, and the network, a tunnel, remote
 * access, the relay, a hub and an agent computer are refused in the surface's own sentence.
 *
 * It says nothing about who is calling: whatever a caller here may not do is for the bars that ask
 * (`person-bar.ts`, `front-door-bar.ts`). It decides only on the real inbound request it is handed,
 * so below the mount a capability behind it is refused (`context/place-pass.ts`).
 *
 * @module lib/http/place-bar
 */
import type { PlaceSentence } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';

/**
 * Refuse a request that is not at this computer.
 *
 * @param facts - The real inbound request's facts.
 * @param sentence - What the surface tells a caller elsewhere.
 * @returns The refusal's problem, or `undefined` when the caller is here.
 */
export function assessPlace(facts: RequestFacts, sentence: PlaceSentence): Problem | undefined {
  if (isAtThisComputer(facts)) return undefined;
  return problemBody('operator_only', { detail: sentence });
}
