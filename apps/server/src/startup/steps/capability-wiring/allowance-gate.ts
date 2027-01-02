/**
 * The boot wiring for an agent's allowance (DOR-5645): what a write's or archive's preflight reads
 * it through, the rule an archive's cancel window asks, and the answer Claude Code's own card asks
 * before it shows (`runtimes/allowance-card.ts`). Every gate decides on the same preflight and rule.
 *
 * It also switches the allowance on: who started a turn's chain is read from the chats' own record
 * this process alone keeps (`core/turn-power/chain-origin/live-origins.ts`). Without it every turn
 * reads `unknown`, and every write asks. The saved record (`chainOriginOf`) answers `team` in more
 * cases, so it is not read here until the allowance is ruled on again with it.
 *
 * And it gives the owner's team-writes rule the store its records are saved in, and the check that
 * asks Linear where an issue or comment, or a team's newest issues, are synced. While that rule is
 * held for a connection, the quiet checks ask the same after an agent's own calls and save it. The
 * saved answers alone say whether it is held.
 *
 * @module startup/steps/capability-wiring/allowance-gate
 */
import type { Db } from '@dorkos/db';
import {
  allowancePreflightFor,
  type AllowancePreflightDeps,
} from '../../../services/connectors/access/allowance-preflight.js';
import {
  allowanceChainOriginOf,
  setAllowanceChainOrigin,
} from '../../../services/core/prompts/agent-allowance.js';
import { setUnaskedWriteStore } from '../../../services/core/prompts/team-write-records.js';
import { setTeamWriteSyncCheck } from '../../../services/connectors/access/team-write-preflight.js';
import {
  linearSyncCheck,
  type SyncCheckDeps,
} from '../../../services/connectors/access/team-writes/sync-check.js';
import {
  quietSyncChecks,
  type QuietCheckDeps,
} from '../../../services/connectors/access/team-writes/quiet-checks.js';
import { readSyncBar } from '../../../services/connectors/access/team-writes/sync-bar.js';
import {
  setTeamWritesActivity,
  setTeamWritesReady,
} from '../../../services/connectors/access/team-writes-store.js';
import { setQuietSyncChecks } from '../../../services/connectors/access/team-writes/team-write-run.js';
import { unaskedWriteStore } from '../../../services/connectors/access/team-writes/unasked-writes-store.js';
import type { EveryAgentActivitySink } from '../../../services/connectors/every-agent-activity.js';
import { principalTurnOf } from '../../../services/connectors/principal/server-principal.js';
import { liveChainOriginOf } from '../../../services/core/turn-power/turn-start-marks.js';
import { allowanceAllows, allowanceCardCheck } from '../../../services/core/prompts/should-ask.js';
import {
  appRowTakesCall,
  setAppRowServerFacts,
} from '../../../services/core/prompts/app-row-decision.js';
import { permissionGateSources } from '../../../services/core/capabilities/permission-enforcement.js';
import { getAgentIdentityService } from '../../../services/core/agent-identity/agent-identity-service.js';
import { isLanAccessOpen } from '../../../services/core/lan-access/lan-trust.js';
import { setAllowanceCardCheck } from '../../../services/runtimes/allowance-card.js';
import type { ConnectorExecutionCapabilityDeps } from '../../../services/connectors/execution/execution-capabilities.js';

/** What the connector tools read an agent's allowance through (`connectorExecutionDeps.allowance`). */
export type AllowanceGateDeps = AllowancePreflightDeps &
  NonNullable<ConnectorExecutionCapabilityDeps['allowance']>;

/**
 * Switch the allowance on, wire the connected-app rows' server facts and Claude Code's card, and return what the connector tools read
 * it through.
 *
 * @param authorization - The connector authorization service.
 * @param broker - The connector execution broker, for the team pre-read and the sync checks.
 * @param db - The connector database.
 * @param linearQuery - The checked Linear query's authorization, for the sync checks.
 * @param activity - The Activity trail, for the lines that say a connection's switch can be turned
 *   on, or that a new sign-in turned it off.
 */
export function wireAllowanceGate(
  authorization: AllowancePreflightDeps['authorization'],
  broker: AllowancePreflightDeps['broker'] & SyncCheckDeps['broker'],
  db: Db,
  linearQuery: QuietCheckDeps['authorization'],
  activity: QuietCheckDeps['activity'] & EveryAgentActivitySink
): AllowanceGateDeps {
  setAppRowServerFacts({
    describeAgent: async (agentPath) => getAgentIdentityService()?.describeAgent(agentPath),
    networkOpen: isLanAccessOpen,
  });
  setAllowanceChainOrigin(liveChainOriginOf);
  setUnaskedWriteStore(unaskedWriteStore(db));
  const syncReads = { authorization: linearQuery, broker };
  setTeamWriteSyncCheck(linearSyncCheck(syncReads));
  setTeamWritesActivity(activity);
  setTeamWritesReady((connectionId) => readSyncBar(db, connectionId).met);
  setQuietSyncChecks(quietSyncChecks({ ...syncReads, db, activity }));
  const reads = { authorization, broker, db, origin: allowanceChainOriginOf };
  setAllowanceCardCheck(
    allowanceCardCheck(allowancePreflightFor(reads), principalTurnOf, (call) =>
      appRowTakesCall(call, permissionGateSources())
    )
  );
  return {
    ...reads,
    archiveAllowed: (preflight, identity) =>
      allowanceAllows('connectors.execute_destructive', preflight, identity),
  };
}
