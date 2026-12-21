/**
 * A card a mark raises, end to end (spec `fewer-asks` §5.2, §5.5): a connector write in a turn
 * that read a connected app goes through the real permission gate and the real tier gate, which
 * raise the card exactly as before and write its `asked` row, linked to the turn's `turn.marked`
 * rows; a person's answer through the real approvals store writes the answered row.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-levels.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { resetMarkRecord, setTurnMarkedSink, turnIdOf } from '../mark-record.js';
import { resetMarkOutcomes, setMarkOutcomeSink, settleMarkCard } from '../mark-outcomes.js';
import { writeTurnMarkedRow } from '../../../../record/audit/turn-marked-rows.js';
import { writeMarkOutcomeRow } from '../../../../record/audit/mark-outcome-rows.js';
import { setApprovalAnsweredListener } from '../../../approvals/approval-settle.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import { gateViewOf } from '../../../capabilities/declarations/gate-action.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
} from '../../../capabilities/permission-enforcement.js';
import { AuditLog } from '../../../../record/audit/audit-log.js';
import { AccountIds } from '../../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../../record/audit/audit-trail.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';

const AGENT = {
  agentPath: '/agents/wren',
  displayName: 'Wren',
  createdAt: new Date().toISOString(),
};
let auditDb: Db;
let approvals: ApprovalService;

/** One turn on `sessionId`, below Full, through the real turn recorder. */
async function turn(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: AGENT.agentPath })) {
    // drain
  }
}

/** Every audit row with this action, its change and links parsed. */
function rowsOf(action: string) {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === action)
    .map((row) => ({
      ...row,
      after: (JSON.parse(row.change!) as { after: Record<string, unknown> }[])[0]!.after,
      links: JSON.parse(row.links ?? '{}') as { markEvents?: string[]; approvalId?: string },
    }));
}

beforeEach(() => {
  auditDb = createTestDb();
  setContinuationHoldDb(createTestDb());
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  setMarkOutcomeSink(writeMarkOutcomeRow);
  setApprovalAnsweredListener(settleMarkCard);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  resetChosenTurns();
  registerTestHomes([AGENT.agentPath]);
});
afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setContinuationHoldDb(undefined);
  setTurnMarkedSink(undefined);
  setMarkOutcomeSink(undefined);
  setApprovalAnsweredListener(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetMarkOutcomes();
  resetSessionKeys();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('a card the real gate raises for a mark', () => {
  it('writes the asked row linked to the turn’s mark rows, and the answer a person gives', async () => {
    const chat = 'mark-card-gate-1';
    await turn(chat);
    markRunningTurnOutsider(chat, AGENT.agentPath, {
      kind: 'connector',
      connectionId: 'conn-tracker',
      toolkit: 'linear',
    });
    const marked = rowsOf('turn.marked').map((row) => row.id);
    expect(marked).toHaveLength(1);

    const action = composeCapabilityRegistryForDocs()
      .capabilities.map((capability) => gateViewOf(capability))
      .find((view) => view.id === 'connectors.execute_write')!;
    const permission = await resolveCallPermission({
      action,
      identity: AGENT,
      sessionId: chat,
      input: {},
    });
    const decision = enforceCapabilityTier({
      action,
      input: {},
      permission,
      identity: AGENT,
      requestingSession: { sessionId: chat },
      retryChannel: 'mcp-argument',
    });
    // The gate answers as it always did: a card.
    if (decision.outcome !== 'approval_required') throw new Error(decision.outcome);

    const [asked] = rowsOf('turn.mark_card');
    expect(asked!.after).toEqual({
      turnId: turnIdOf(chat),
      action: 'connectors.execute_write',
      outcome: 'asked',
    });
    expect(asked!.links).toEqual({ markEvents: marked, approvalId: decision.payload.approvalId });

    approvals.deny(decision.payload.approvalId);
    const answered = rowsOf('turn.mark_card').map((row) => row.after.outcome);
    expect(answered).toEqual(['asked', 'card-denied']);
    expect(rowsOf('turn.mark_card')[1]!.links.markEvents).toEqual(marked);
  });
});
