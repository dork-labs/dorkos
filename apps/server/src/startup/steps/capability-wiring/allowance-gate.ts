/**
 * The boot wiring for an agent's allowance (DOR-5645): what a write's or archive's preflight reads
 * it through, the rule an archive's cancel window asks, and the answer Claude Code's own card asks
 * before it shows (`runtimes/allowance-card.ts`). Every gate decides on the same preflight and rule.
 *
 * @module startup/steps/capability-wiring/allowance-gate
 */
import type { Db } from '@dorkos/db';
import {
  allowancePreflightFor,
  type AllowancePreflightDeps,
} from '../../../services/connectors/access/allowance-preflight.js';
import { allowanceChainOriginOf } from '../../../services/core/prompts/agent-allowance.js';
import { allowanceAllows, allowanceCardCheck } from '../../../services/core/prompts/should-ask.js';
import { setAllowanceCardCheck } from '../../../services/runtimes/allowance-card.js';
import type { ConnectorExecutionCapabilityDeps } from '../../../services/connectors/execution/execution-capabilities.js';

/** What the connector tools read an agent's allowance through (`connectorExecutionDeps.allowance`). */
export type AllowanceGateDeps = AllowancePreflightDeps &
  NonNullable<ConnectorExecutionCapabilityDeps['allowance']>;

/**
 * Wire Claude Code's card to the allowance, and return what the connector tools read it through.
 *
 * @param authorization - The connector authorization service.
 * @param broker - The connector execution broker, for the team pre-read.
 * @param db - The connector database.
 */
export function wireAllowanceGate(
  authorization: AllowancePreflightDeps['authorization'],
  broker: AllowancePreflightDeps['broker'],
  db: Db
): AllowanceGateDeps {
  const reads = { authorization, broker, db, origin: allowanceChainOriginOf };
  setAllowanceCardCheck(allowanceCardCheck(allowancePreflightFor(reads)));
  return {
    ...reads,
    archiveAllowed: (preflight, identity) =>
      allowanceAllows('connectors.execute_destructive', preflight, identity),
  };
}
