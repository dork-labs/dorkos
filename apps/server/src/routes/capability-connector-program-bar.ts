/**
 * The `connector-program` bar as the capability mount runs it: the check the connector routes for
 * programs run (`lib/http/connector-program-bar.ts`), for the door the surface names
 * (`http.connectorProgramDoor`), on the real inbound request, on the REST path and on `/invoke`
 * alike. On a pass it mints the bar's own pass, never a person proof. The `connector-requester`
 * bar is here too: the check `POST /api/connectors/reviews` runs, which a program or the owner in
 * the app passes.
 *
 * @module routes/capability-connector-program-bar
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  resolveProgramPrincipal,
  resolveReviewProgram,
  resolveReviewRequester,
  type ConnectorProgramPolicy,
} from '../lib/http/connector-program-bar.js';
import { connectorProgramPassed } from '../services/core/capabilities/context/connector-program-pass.js';
import { connectorRequesterPassed } from '../services/core/capabilities/context/connector/connector-requester-pass.js';
import type { CallerBarCheck } from './capability-person-bars.js';

/** Every caller this bar lets through is a program. */
const TAG = 'connector-program-bar:program';

/**
 * The connector bar a surface declares, or `undefined` when it declares neither, or when the
 * policy was not handed over (the registry then refuses the capability).
 *
 * @param http - The capability's HTTP surface (compose requires a `connector-program` bar's door).
 * @param policy - The deployment owner, the login and origin policy, and the key's principal mint.
 */
export function connectorBarCheck(
  http: HttpSurface,
  policy: ConnectorProgramPolicy | undefined
): CallerBarCheck | undefined {
  if (!policy) return undefined;
  if (http.callerBar === 'connector-requester') {
    return (facts) => {
      const outcome = resolveReviewRequester(facts, policy);
      if (!outcome.ok) return outcome;
      const pass = connectorRequesterPassed(outcome.caller);
      return {
        ok: true,
        tag: `connector-requester-bar:${outcome.caller.kind}`,
        passes: { connectorRequesterPass: pass },
      };
    };
  }
  if (http.callerBar !== 'connector-program') return undefined;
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
