/**
 * The `connector-program` bar as the capability mount runs it: the check the connector routes for
 * programs run (`lib/http/connector-program-bar.ts`), for the door the surface names
 * (`http.connectorProgramDoor`), on the real inbound request, on the REST path and on `/invoke`
 * alike. On a pass it mints the bar's own pass, never a person proof.
 *
 * @module routes/capability-connector-program-bar
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  resolveProgramPrincipal,
  resolveReviewProgram,
  type ConnectorProgramPolicy,
} from '../lib/http/connector-program-bar.js';
import { connectorProgramPassed } from '../services/core/capabilities/context/connector-program-pass.js';
import type { CallerBarCheck } from './capability-person-bars.js';

/** Every caller this bar lets through is a program. */
const TAG = 'connector-program-bar:program';

/**
 * The bar for one surface, or `undefined` when its policy was not handed over (the registry then
 * refuses the capability).
 *
 * @param http - The capability's HTTP surface (compose requires its door).
 * @param policy - The deployment owner, the login and origin policy, and the key's principal mint.
 */
export function connectorProgramCheck(
  http: HttpSurface,
  policy: ConnectorProgramPolicy | undefined
): CallerBarCheck | undefined {
  if (!policy) return undefined;
  if (http.connectorProgramDoor === 'access') {
    return (facts) => {
      const outcome = resolveProgramPrincipal(facts, policy);
      if (!outcome.ok) return outcome;
      const pass = connectorProgramPassed({ door: 'access', principal: outcome.caller });
      return { ok: true, tag: TAG, passes: { connectorProgramPass: pass } };
    };
  }
  return (facts) => {
    const outcome = resolveReviewProgram(facts, policy);
    if (!outcome.ok) return outcome;
    const pass = connectorProgramPassed({ door: 'review', requester: outcome.caller });
    return { ok: true, tag: TAG, passes: { connectorProgramPass: pass } };
  };
}
