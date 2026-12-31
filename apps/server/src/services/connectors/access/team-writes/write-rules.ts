/**
 * The prompt rules the connected apps' code asks and serves (`core/prompts/`), for every file here
 * that needs one.
 *
 * @module services/connectors/access/team-writes/write-rules
 */
export {
  chatsOf,
  connectorGateFacts,
  settleHandedOn,
  takeUnaskedWrite,
  takeWholeTurnYes,
  teamIssueWriteChecks,
  teamIssueWritesSupported,
  teamIssueWriteTarget,
  teamWriteWhyNow,
  trackerNameOf,
  writesBackSupported,
} from '../../../core/prompts/connector-rules.js';
