/**
 * The loopback listener's principals: the runtime principal service, with each
 * turn's agent identity frozen before launch, and each opened binding reported
 * to the run record as a `bound` fact, so the binding links to the chat's one
 * live run or to none (spec `computer-side-starts-alone` C10-2).
 *
 * @module startup/agent-tool-reach/agent-scoped-principals
 */
import {
  ensureInSessionAgentIdentity,
  getAgentIdentityService,
} from '../../services/core/agent-identity/index.js';
import type { ConnectorRuntimePrincipalPort } from '../../services/core/connections-lease/index.js';
import { AgentIdentitySnapshotPrincipalPort } from '../../services/runtimes/connector-mcp/index.js';
import { turnFacts } from '../../services/session/turn-port/index.js';

/**
 * Layer the identity snapshots and the `bound` report over the principals.
 *
 * @param principals - The runtime principal service.
 */
export function agentScopedPrincipals(
  principals: ConnectorRuntimePrincipalPort
): AgentIdentitySnapshotPrincipalPort {
  return new AgentIdentitySnapshotPrincipalPort({
    principals,
    snapshotIdentity: ensureInSessionAgentIdentity,
    identityWasRevoked: async (agentPath) =>
      (await getAgentIdentityService()?.describeAgent(agentPath))?.inactive === 'revoked',
    reportBound: (fact) => turnFacts()?.report(fact),
  });
}
