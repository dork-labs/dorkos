/**
 * What the connected apps' own code (`services/connectors/`) uses of the prompt rules here, in one
 * place: which apps and writes each rule covers, what a call says about itself, and what happens to
 * a write the owner's team-writes rule let through.
 *
 * @module services/core/prompts/connector-rules
 */
export { connectorGateFacts } from './connector-gate-facts.js';
export {
  teamIssueWriteChecks,
  teamIssueWritesSupported,
  teamIssueWriteTarget,
  trackerNameOf,
} from './team-issue-writes.js';
export { chatsOf, teamWriteWhyNow } from './team-write-decision.js';
export { takeUnaskedWrite } from './team-write-records.js';
export { settleHandedOn, takeWholeTurnYes } from './team-write-turn-yes.js';
export { writesBackSupported } from './writes-back-toolkits.js';
