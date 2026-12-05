/**
 * The boot wiring for an agent's allowance (DOR-5645): what a write's preflight reads it through,
 * and the answer Claude Code's own card asks before it shows (`runtimes/allowance-card.ts`). Both
 * gates then decide on the same preflight and the same rule.
 *
 * @module startup/steps/capability-wiring/allowance-gate
 */
import type { Db } from '@dorkos/db';
import {
  allowancePreflightFor,
  type AllowancePreflightDeps,
} from '../../../services/connectors/access/allowance-preflight.js';
import { allowanceChainOriginOf } from '../../../services/core/prompts/agent-allowance.js';
import { allowanceCardCheck } from '../../../services/core/prompts/should-ask.js';
import { setAllowanceCardCheck } from '../../../services/runtimes/allowance-card.js';

/**
 * Wire Claude Code's card to the allowance, and return what the write tool's preflight reads it
 * through (`connectorExecutionDeps.allowance`).
 *
 * @param authorization - The connector authorization service.
 * @param broker - The connector execution broker, for the team pre-read.
 * @param db - The connector database.
 */
export function wireAllowanceGate(
  authorization: AllowancePreflightDeps['authorization'],
  broker: AllowancePreflightDeps['broker'],
  db: Db
): AllowancePreflightDeps {
  const reads = { authorization, broker, db, origin: allowanceChainOriginOf };
  setAllowanceCardCheck(allowanceCardCheck(allowancePreflightFor(reads)));
  return reads;
}
