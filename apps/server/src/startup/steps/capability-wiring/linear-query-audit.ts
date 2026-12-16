/**
 * The checked Linear query's audit writer (DOR-5645): one row per call, as the calling agent, on
 * the shell's `flow-cli` surface. Wired here so the connector domain reaches the audit trail
 * through a port rather than importing it.
 *
 * @module startup/steps/capability-wiring/linear-query-audit
 */
import type { LinearQueryAuditPort } from '../../../services/connectors/execution/linear-query/linear-query-capability.js';
import { recordAudit, runAsAgent } from '../../../services/record/audit/audit-trail.js';

/** Write one checked query's audit row, in the calling agent's own audit scope. */
export const recordLinearQuery: LinearQueryAuditPort = (caller, row) => {
  runAsAgent(caller.identity, caller.sessionId, () => recordAudit(row), { surface: 'flow-cli' });
};
